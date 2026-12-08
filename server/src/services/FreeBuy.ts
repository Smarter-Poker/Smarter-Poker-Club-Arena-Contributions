/**
 * FREE BUY TOURNAMENTS - Dan 2026-09-04.
 *
 * "YOUR FIRST BUY IN IS FREE, 3000 CHIPS STARTING STACK ... PLAYERS CAN ADD ON
 *  AS SOON AS THEY SIT DOWN, AND ALSO AT THE BREAK. ADD ON GETS 10,000 CHIPS."
 *
 * A Free Buy is NOT a freeroll. A freeroll is free and stays free; a Free Buy
 * gives away the first entry and sells rebuys and add-ons, so it earns. That
 * distinction matters for the guarantee: the headline number is a CEILING on
 * house exposure, not a cost, because every rebuy and add-on paid at the table
 * goes into the same prize pool and the house only funds the shortfall.
 *
 * Pure module: no clock, no IO, no randomness. Horse behaviour is a sha256 of
 * (horse, event), so the same horse makes the same choice every time the
 * question is asked - a re-evaluated tick cannot produce a different field.
 */

import { DSS_CLUB_ID, MIDWAY_UNION_ID, shHash } from './StableHand.js';
import { guaranteeShortNow } from './horseOverlayCover.js';
import {
  mttSpeedColumns,
  mttPayoutPercent,
  mttPayoutDepthPercent,
} from '../tournament/mttStructurePolicy.js';
import { MIDWAY_FREE_BUY_GUARANTEES } from '../tournament/midwayStructurePolicy.js';
import {
  isMidwayFreeBuy,
  midwayFreeBuyFormatFor,
  MIDWAY_FREE_BUY_FORMATS,
  withMidwayFreeBuyPolicy,
} from '../tournament/midwayFreeBuyPolicy.js';

/* ------------------------------------------------------------------ */
/* The two tiers                                                       */
/* ------------------------------------------------------------------ */

export type FreeBuyTier = 'standard' | 'feature';

export interface FreeBuyConfig {
  tier: FreeBuyTier;
  guarantee: number;
  /** The first entry. Free, by definition - this is what makes it a Free Buy. */
  buyIn: 0;
  startingChips: number;
  rebuyCost: number;
  rebuyChips: number;
  addOnCost: number;
  addOnChips: number;
  lateRegMinutes: number;
  /**
   * The Free Buy's own ladder, NOT the house turbo.
   *
   * Three of Dan's numbers decide this and they are not compatible with
   * TURBO: 3,000 to start, a 10,000 add-on, and an hour of late registration.
   * The house TURBO is 24 levels and 57 minutes end to end, so at the one-hour
   * mark the big blind is 1,500,000 against a 13,000 stack - zero big blinds,
   * and an add-on worth nothing by the time it can be taken. See
   * BLIND_STRUCTURES.FREE_BUY for the measured comparison.
   */
  blindStructure: 'FREE_BUY';
  /** Seats on the board. Sized so the field's own rebuys and add-ons cover the
   *  guarantee without help: see freeBuyBreakEvenEntrants. */
  maxPlayers: number;
  minPlayers: number;
}

/** Dan 2026-09-04: "$250 FREE BUY IS $1 REBUY AND $1 ADD ON". The $500
 *  feature's $2 rebuy and add-on are SUPERSEDED (Dan 2026-10-16, verbatim): "ALL
 *  REBUY ADD ON'S FOR MIDWAY UNION ARE 1 CHIP REBUY ADD ON NOT 2". Both tiers
 *  charge 1.
 *
 *  THE ADD-ON PAYS THE STARTING STACK, EXACTLY (Dan 2026-11-01, verbatim): "AN
 *  ADD ON CAN NEVER EXCEED THE AMOUNT OF CHIPS THAT THE TOURANMENT STARTED
 *  WITH, THE ADD ON SHOULD THE SAME AMOUNT OF CHIPS THAT YOU START WITH IN THE
 *  TOURNAMENT, NEVER LESS!" This supersedes the earlier 10,000-chip Free Buy
 *  add-on: both tiers now pay the 3,000 starting stack. At 1 chip it is still
 *  near-free value, so the participation policy below keeps deciding which
 *  horses take one. */
export const FREE_BUY_TIERS: Record<FreeBuyTier, FreeBuyConfig> = {
  standard: {
    tier: 'standard',
    guarantee: 250,
    buyIn: 0,
    startingChips: 3000,
    rebuyCost: 1,
    rebuyChips: 3000,
    addOnCost: 1,
    addOnChips: 3000,
    lateRegMinutes: 60,
    blindStructure: 'FREE_BUY',
    maxPlayers: 300,
    minPlayers: 10,
  },
  feature: {
    tier: 'feature',
    guarantee: 500,
    buyIn: 0,
    startingChips: 3000,
    rebuyCost: 1,
    rebuyChips: 3000,
    addOnCost: 1,
    addOnChips: 3000,
    lateRegMinutes: 60,
    blindStructure: 'FREE_BUY',
    maxPlayers: 500,
    minPlayers: 10,
  },
};

/* ------------------------------------------------------------------ */
/* The daily schedule                                                  */
/* ------------------------------------------------------------------ */

export interface FreeBuySlot {
  /** America/Chicago hour. */
  chicagoHour: number;
  tier: FreeBuyTier;
  label: string;
}

/** Dan: "EVERY 4 HOURS STARTING AT 8 AM, 12PM, 4PM 8PM, 12AM. SO 5 FREE ROLLS
 *  A DAY $250'S EACH. 8PM IS $500."
 *
 *  2026-10-16 (Dan): the five slots start on the half hour, 8:30 AM to 12:30
 *  AM (FREE_BUY_SLOT_MINUTE). Owner October 22: morning and midnight are
 *  250; midday, afternoon and Prime Time are 500 in every room, every day.
 *  The tier still controls the existing field size, not the slot guarantee.
 *
 *  These are CHICAGO hours, not UTC. The existing recurring board matches on
 *  `getUTCHours()`, which would drift by an hour twice a year and quietly move
 *  the 8PM feature event to 7PM every November. */
export const FREE_BUY_SLOTS: FreeBuySlot[] = [
  { chicagoHour: 8, tier: 'standard', label: 'Morning Free Buy' },
  { chicagoHour: 12, tier: 'standard', label: 'Midday Free Buy' },
  { chicagoHour: 16, tier: 'standard', label: 'Afternoon Free Buy' },
  { chicagoHour: 20, tier: 'feature', label: 'Prime Time Free Buy' },
  { chicagoHour: 0, tier: 'standard', label: 'Midnight Free Buy' },
];
// Owner 2026-11-03 (the daily 4 to 6 AM window): no tournament starts after
// 11:00 PM. Owner 2026-11-04 restored the 12:30 AM Midnight Free Buy as that
// rule's one carve-out, for the Midway Union only (dailyWindow.ts). Five Free
// Buys a day, each in its own format (midwayFreeBuyPolicy.ts).

/**
 * THE FREE BUYS START ON THE HALF HOUR (Dan 2026-10-16): "MAKE SURE THE FREE
 * BUY TOURNAMENTS ARE STILL RUNNING AT THE SAME TIMES EVERY DAY. AT 8:30AM,
 * 12:30PM 4:30PM 8:30PM AND 12:30AM EVERY DAY." Every slot is
 * `chicagoHour`:30.
 */
export const FREE_BUY_SLOT_MINUTE = 30;

/**
 * A REGISTERED EVENT KEEPS THE GUARANTEE IT WAS PUBLISHED WITH (2026-10-17).
 * Free Buys are spawned three days ahead, so every date before Tuesday
 * 2026-10-20 was published at the previous guarantees (250 standard, 500
 * feature) before Dan doubled them on 2026-10-16. Those 28 occurrences were
 * moved onto the half hour (20261017105003), but their guarantees cannot be:
 * trg_freeze_registered_tournament_settlement_contract freezes a guarantee at
 * the first entrant, for every caller including the engine, because a
 * registered player's advertised contract is immutable. The audit reads a
 * date before FREE_BUY_HALF_HOUR_BOARD_FROM against either guarantee, so the
 * watch reports a wrong board, not the contract law; the half-hour start is
 * required on every date.
 */
export const FREE_BUY_HALF_HOUR_BOARD_FROM = '2026-10-20';

/**
 * THE FIRST SLOT ON THE HALF-HOUR BOARD (2026-10-17). 20261017105003 moved
 * every Free Buy that had not started onto the half hour. The first was the
 * Morning slot of 2026-10-17 (08:00 Chicago, 13:00 UTC, moved to 08:30). An
 * event that started before that ran at the top of the hour, on the board it
 * was published on. That start is correct and stays correct. The audit reads
 * 24 hours back, so without this it called the last four events of the old
 * board wrong for a day, about play that had already finished on time.
 */
export const FREE_BUY_HALF_HOUR_SLOTS_FROM_MS = Date.parse('2026-10-17T13:00:00Z');
export const FREE_BUY_PREVIOUS_GUARANTEES: Record<FreeBuyTier, number> = {
  standard: 250,
  feature: 500,
};

/** The first Midway Free Buy built in the 2026-11-04 rotation: Morning, 5 Nov
 * 2026, 08:30 Chicago (14:30 UTC). The 00:30 Midnight before it is a PKO in
 * both shapes. auditFreeBuyRow reads every Midway event from here on against
 * its slot's own format (midwayFreeBuyPolicy.ts). */
export const MIDWAY_FREE_BUY_ROTATION_FROM_MS = Date.parse('2026-11-05T14:30:00Z');
/** Owner 2026-12-07: every rebuy tournament includes an add-on, including all
 * four Midway Free Buy formats (pko and aiof joined regular and mystery).
 * Events starting before this timestamp ran under the old no-addon rule and
 * stay valid during the rolling 24-hour audit window. */
export const MIDWAY_FREE_BUY_UNIVERSAL_ADDON_FROM_MS = Date.parse('2026-12-08T06:00:00Z');

/**
 * 20261108212837 (2026-11-08 21:28 UTC) stripped the repeated opening blind
 * level and stepped late_reg_levels down from 12 to 11 without stepping
 * rebuy_levels down with it. The five Free Buy slots that started between
 * 2026-11-08T22:30:00Z and 2026-11-09T18:30:00Z ran with late_reg_levels = 11
 * and rebuy_levels = 12 and are immutable after start; every unstarted row from
 * 2026-11-09T22:30:00Z onward has both columns normalized to 11.
 */
export const FREE_BUY_REPEATED_LEVEL_TRANSITION_FROM_MS = Date.parse('2026-11-08T22:30:00Z');
export const FREE_BUY_REPEATED_LEVEL_TRANSITION_TO_MS = Date.parse('2026-11-09T18:30:00Z');

/** 'HH:MM' Chicago start of a slot. */
export function freeBuySlotTime(slot: FreeBuySlot): string {
  return `${String(slot.chicagoHour).padStart(2, '0')}:${String(FREE_BUY_SLOT_MINUTE).padStart(2, '0')}`;
}

/**
 * The name a slot's event is published under (`freeBuyTournamentRow`), and so
 * the only rows that belong to the board.
 *
 * WHY THE BOARD IS READ BY NAME, NOT BY `free_buy` (2026-10-05). Dan made every
 * freeroll a Free Buy ("FREE ROLLS MUST ALWAYS BE SET AS 'FREE BUY'"), so
 * `freeBuyColumns()` writes `free_buy: true` on the $100 Freerolls, the Coffee
 * Break and Early Bird freerolls and every DSS freeroll as well. The hourly
 * watch and `freebuy:verify` selected `free_buy = true` and audited all of
 * them against the five-slot board, so a correct $100 Freeroll at 6:00 AM
 * Chicago read as "not one of the five slots" and the watch held a warning
 * open since 2026-09-11 that described no fault in the board at all.
 */
export function freeBuyBoardName(slot: FreeBuySlot): string {
  return `${slot.label} (NLH)`;
}

/** Every name the board publishes under, for selecting its rows. */
export const FREE_BUY_BOARD_NAMES: readonly string[] = FREE_BUY_SLOTS.map(freeBuyBoardName);

export function slotForChicagoHour(hour: number): FreeBuySlot | null {
  return FREE_BUY_SLOTS.find((s) => s.chicagoHour === hour) ?? null;
}

/** Owner October 22: guarantees are authored by slot, shared by both creators.
 * Keep the existing field sizes and purchase terms when midday/afternoon
 * use the 500 guarantee; changing a guarantee must not change their capacity. */
export function freeBuyConfigForSlot(slot: FreeBuySlot): FreeBuyConfig {
  return {
    ...FREE_BUY_TIERS[slot.tier],
    guarantee: slot.chicagoHour === 8 || slot.chicagoHour === 0 ? 250 : 500,
  };
}

/** Guarantee exposure per published host per day. The only published host is
 * the Midway Union, whose guarantees are authored per slot (owner 2026-11-04):
 * Morning 250 + Afternoon 500 = 750; the PKO and mystery slots guarantee 0. */
export function dailyGuaranteePerHost(): number {
  return FREE_BUY_SLOTS.reduce(
    (sum, s) =>
      sum + (MIDWAY_FREE_BUY_GUARANTEES[freeBuyBoardName(s)] ?? freeBuyConfigForSlot(s).guarantee),
    0
  );
}

/** A Free Buy's prize pool is fed by rebuys and add-ons, so the house only
 *  funds the SHORTFALL. This is the number that actually leaves the treasury. */
export function overlayFor(guarantee: number, collected: number): number {
  return Math.max(0, guarantee - collected);
}

/* ------------------------------------------------------------------ */
/* The add-on window                                                   */
/* ------------------------------------------------------------------ */

/**
 * Dan: add on "AS SOON AS THEY SIT DOWN, AND ALSO AT THE BREAK", and
 * "ONE HOUR FOR LATE REG, THEN THE ADD ON PERIOD."
 *
 * Read together those are not two windows, they are ONE window that opens when
 * the event starts and closes when the add-on break ends. A player may take
 * their single add-on at any point inside it - immediately, or at the break.
 * Modelling it as two windows would need a second add-on slot per player and
 * would break `tournament_players.add_on`, which is a boolean.
 *
 * The engine's normal behaviour is the opposite: the window opens for 60
 * seconds once late registration closes. Free Buy sets `addon_from_start`, and
 * that flag is the only thing that changes.
 */
export interface AddOnWindow {
  opensAtMs: number;
  closesAtMs: number;
}

export const ADDON_BREAK_MS = 60_000;

export function addOnWindowFor(startMs: number, cfg: FreeBuyConfig): AddOnWindow {
  return {
    opensAtMs: startMs,
    closesAtMs: startMs + cfg.lateRegMinutes * 60_000 + ADDON_BREAK_MS,
  };
}

export function addOnOpen(nowMs: number, w: AddOnWindow): boolean {
  return nowMs >= w.opensAtMs && nowMs < w.closesAtMs;
}

/** Late registration and the rebuy period end together, one hour in. */
export function rebuysOpen(nowMs: number, startMs: number, cfg: FreeBuyConfig): boolean {
  return nowMs < startMs + cfg.lateRegMinutes * 60_000;
}

/* ------------------------------------------------------------------ */
/* Horse behaviour                                                     */
/* ------------------------------------------------------------------ */

/** Owner update 2026-10-27: each eligible MTT horse takes an add-on with a
 * 74% random chance, replacing the previous 100% policy. The per-horse/event
 * hash keeps that choice stable across repeat offers and engine restarts.
 * The purchase RPC still owns seat/funding checks; early timing is unchanged. */
export const HORSE_ADDON_IMMEDIATE_RATE = 0.35;
export const HORSE_ADDON_PARTICIPATION_RATE = 0.74;

/** Owner rule 2026-11-04: in the Midway Union's daily Free Buys that offer an
 * add-on (Morning 08:30, Prime Time 20:30) horses take it at a 90% clip. Every
 * other room keeps the 74% rate above. */
export const MIDWAY_FREE_BUY_HORSE_ADDON_RATE = 0.9;

/** The participation rate for a tournament row (the manager's cached row). */
export function horseAddOnRateFor(row: Record<string, unknown> | null | undefined): number {
  // Owner 2026-11-13: every horse in an event whose guarantee is still short adds on.
  if (row && guaranteeShortNow(typeof row.id === 'string' ? row.id : null)) return 1;
  return row && isMidwayFreeBuy(row)
    ? MIDWAY_FREE_BUY_HORSE_ADDON_RATE
    : HORSE_ADDON_PARTICIPATION_RATE;
}

export function horseTakesAddOn(
  horseId: string,
  eventId: string,
  rate: number = HORSE_ADDON_PARTICIPATION_RATE
): boolean {
  return shHash(horseId, eventId, 'addon-participation') % 1000 < rate * 1000;
}

export function horseAddsOnImmediately(horseId: string, eventId: string): boolean {
  return shHash(horseId, eventId, 'addon-immediate') % 1000 < HORSE_ADDON_IMMEDIATE_RATE * 1000;
}

export type AddOnTiming = 'immediate' | 'at_break' | 'busted_before_break' | 'declined';

/**
 * When this horse takes its add-on. Eligible horses belong to the stable 74%
 * participation cohort for their event. Busted entries
 * cannot buy chips, and the canonical purchase RPC still owns funding checks.
 */
export function horseAddOnTiming(
  horseId: string,
  eventId: string,
  aliveAtBreak: boolean,
  rate: number = HORSE_ADDON_PARTICIPATION_RATE
): AddOnTiming {
  if (!horseTakesAddOn(horseId, eventId, rate)) return 'declined';
  if (horseAddsOnImmediately(horseId, eventId)) return 'immediate';
  return aliveAtBreak ? 'at_break' : 'busted_before_break';
}

/** Dan: "HORSES REBUY BACK INTO THE EVENT RANDOMLY 0-5 TIMES." Deterministic
 *  per (horse, event) so the same horse does not get a different allowance
 *  each time the engine asks. */
export const HORSE_MAX_REBUYS = 5;

/** Midway Free Buys (2026-11-04) decide each bust with the 90% draw in
 * horseChoosesTournamentRebuy; the hashed 0..5 allowance would silently cut
 * that share (an allowance-0 horse never rebuys), so there it is only the
 * upper bound of 5. The purchase RPC still applies the event's own max_rebuys. */
export function horseRebuyAllowance(
  horseId: string,
  eventId: string,
  tournament?: Record<string, unknown> | null
): number {
  if (tournament && isMidwayFreeBuy(tournament)) return HORSE_MAX_REBUYS;
  // A short guarantee lifts the hashed allowance to its upper bound (owner 2026-11-13).
  if (guaranteeShortNow(eventId)) return HORSE_MAX_REBUYS;
  return shHash(horseId, eventId, 'rebuy-allowance') % (HORSE_MAX_REBUYS + 1); // 0..5
}

export function horseMayRebuy(opts: {
  horseId: string;
  eventId: string;
  rebuysTaken: number;
  nowMs: number;
  startMs: number;
  cfg: FreeBuyConfig;
  available: number;
  tournament?: Record<string, unknown> | null;
}): boolean {
  if (!rebuysOpen(opts.nowMs, opts.startMs, opts.cfg)) return false;
  if (opts.rebuysTaken >= horseRebuyAllowance(opts.horseId, opts.eventId, opts.tournament)) {
    return false;
  }
  // Never spend chips a wallet does not have. Free Buy is free to ENTER; a
  // rebuy is real money out of the club wallet like any other.
  return opts.available >= opts.cfg.rebuyCost;
}

/** What the whole field is expected to contribute, for overlay forecasting. */
export function projectedCollected(opts: {
  entrants: number;
  expectedRebuysPerEntrant: number;
  addOnRate: number;
  cfg: FreeBuyConfig;
}): number {
  const rebuys = opts.entrants * opts.expectedRebuysPerEntrant * opts.cfg.rebuyCost;
  const addOns = opts.entrants * opts.addOnRate * opts.cfg.addOnCost;
  return Math.round((rebuys + addOns) * 100) / 100;
}

/* ------------------------------------------------------------------ */
/* WHEN A SLOT ACTUALLY HAPPENS                                        */
/* ------------------------------------------------------------------ */

/**
 * The slots above are CHICAGO wall-clock hours, and the board they have to
 * land on is stored in UTC. Everything in this section converts between the
 * two, and none of it may reach for getUTCHours(): Chicago is UTC-5 for eight
 * months of the year and UTC-6 for four, so a scheduler that treats 20:00
 * Chicago as a fixed UTC hour moves the feature event to 19:00 every November
 * and back again every March.
 */
const CHICAGO_PARTS = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Chicago',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

export interface ChicagoParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

/** The Chicago wall clock at a UTC instant. */
export function chicagoParts(ms: number): ChicagoParts {
  const p = Object.fromEntries(
    CHICAGO_PARTS.formatToParts(new Date(ms)).map((x) => [x.type, x.value])
  );
  return {
    year: Number(p.year),
    // hour12:false still renders midnight as "24" in some ICU versions.
    hour: Number(p.hour) % 24,
    month: Number(p.month),
    day: Number(p.day),
    minute: Number(p.minute),
    second: Number(p.second),
  };
}

/** The Chicago calendar day an instant falls in, as YYYY-MM-DD. Half of the
 *  idempotency key: one Free Buy per (host, slot, Chicago date). */
export function chicagoDayKey(ms: number): string {
  const p = chicagoParts(ms);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

/** Chicago's offset from UTC, in ms, at this instant. Negative all year. */
function chicagoOffsetMs(ms: number): number {
  const p = chicagoParts(ms);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - ms;
}

/**
 * The UTC instant of a Chicago wall-clock hour on a given Chicago date.
 *
 * Two passes, because the offset depends on the answer: the first guess uses
 * the offset at the naive instant, the second re-reads the offset AT that
 * guess and corrects it. That converges for every real instant and is the
 * standard way to do this without a timezone library.
 *
 * Neither DST discontinuity can bite here. The spring-forward gap is
 * 02:00-03:00 and the fall-back repeat is 01:00-02:00; the Free Buys
 * start at 00:30, 08:30, 12:30, 16:30 and 20:30, so no slot ever lands on a wall-clock time
 * that either does not exist or happens twice.
 */
export function chicagoWallClockToUtcMs(dayKey: string, hour: number, minute = 0): number {
  const [y, m, d] = dayKey.split('-').map(Number);
  const naive = Date.UTC(y, m - 1, d, hour, minute, 0);
  const first = naive - chicagoOffsetMs(naive);
  return naive - chicagoOffsetMs(first);
}

/** Owner November 1: publish every Free Buy a full day ahead so its
 * large preregistration field can build before players plan their day.
 * Identity remains host + slot start, so multiple future slots are distinct.
 */
export const FREE_BUY_PUBLISH_LEAD_MS = 24 * 60 * 60 * 1000;

export interface DueFreeBuy {
  slot: FreeBuySlot;
  /** Chicago calendar date of the slot, YYYY-MM-DD. */
  dayKey: string;
  /** UTC ms the event starts. */
  startMs: number;
}

/**
 * Every slot whose start is inside the publication lead and still ahead of us.
 *
 * A slot already past is NEVER created. An engine that was down over 20:00
 * does not get to publish a tournament that started an hour ago; the next slot
 * is three hours away and the board recovers on its own.
 */
export function freeBuySlotsDue(
  nowMs: number,
  leadMs: number = FREE_BUY_PUBLISH_LEAD_MS
): DueFreeBuy[] {
  const out: DueFreeBuy[] = [];
  // Today AND tomorrow in Chicago: the 00:30 slot belongs to the NEXT calendar
  // day and comes inside the lead at 21:30 the evening before, so a scheduler
  // reading only "today" would never see the midnight event at all.
  // A spring-forward day is only 23 hours: a rolling 24-hour window can
  // cross three calendar dates. Include the intermediate date as well.
  const days = new Set([0, 12, 24].map((hours) => chicagoDayKey(nowMs + hours * 60 * 60 * 1000)));
  for (const dayKey of days) {
    for (const slot of FREE_BUY_SLOTS) {
      const startMs = chicagoWallClockToUtcMs(dayKey, slot.chicagoHour, FREE_BUY_SLOT_MINUTE);
      if (startMs <= nowMs) continue;
      if (startMs - nowMs > leadMs) continue;
      out.push({ slot, dayKey, startMs });
    }
  }
  return out.sort((a, b) => a.startMs - b.startMs);
}

/* ------------------------------------------------------------------ */
/* THE TWO HOSTS                                                       */
/* ------------------------------------------------------------------ */

/**
 * A host is the bucket the whole of Operation Stable Hand counts in, and it is
 * the bucket a Free Buy is created in too.
 *
 * unionId IS NOT COSMETIC AND IS NOT OPTIONAL. fn_ca_fund_overlay_on_lock
 * funds a guarantee from union_wallets when union_id is set and from
 * clubs.chip_treasury when it is not. Midway Union's own treasury holds 0.66
 * chips against a union bank of 66,596, so a Union Free Buy created WITHOUT
 * union_id would draw its overlay from an empty pocket and fail the lock.
 * Deep Stack Society is a standalone club and correctly has no union.
 */
export interface FreeBuyHost {
  hostId: string;
  /** tournaments.club_id */
  clubId: string;
  /** tournaments.union_id, or null for a standalone club. */
  unionId: string | null;
  label: string;
}

/**
 * The Free Buy hosts, in the order their boards are filled.
 *
 * Deep Stack Society is commented out under the 2026-10-04 operator hold; the
 * note on its entry below has the detail. Restoring it makes this two again.
 *
 * Midway Union stamps club_id AND union_id with the union id, which is the
 * shape every house-owned event on this platform has always had and is what
 * routes the overlay to union_wallets. Deep Stack Society is standalone: its
 * union_id is null and its overlay comes from clubs.chip_treasury.
 */
export const FREE_BUY_HOSTS: FreeBuyHost[] = [
  {
    hostId: MIDWAY_UNION_ID,
    clubId: MIDWAY_UNION_ID,
    unionId: MIDWAY_UNION_ID,
    label: 'Midway Union',
  },
];

/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  A HELD HOST STOPS BEING PUBLISHED FOR. IT DOES NOT STOP BEING A HOST.
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * OPERATOR HOLD 2026-10-04 (owner: "pause any and all horses and games that are
 * running inside of deep stack society until further notice", then "disable any
 * and all games now"). Deep Stack Society's Spin and SNG boards were stopped at
 * source with fn_spin_deactivate, which drops the club from
 * activatedSpinOwners(). This board had no such database gate: FREE_BUY_HOSTS is
 * a constant and checkAndCreateFreeBuys walked it every FREE_BUY_TICK_MS, so DSS
 * kept gaining a Free Buy MTT per due slot after everything else had stopped.
 *
 * IT HAS ONE NOW (2026-10-05). checkAndCreateFreeBuys reads each host's
 * effective fleet policy and declines to publish for a held club, failing
 * CLOSED on an unreadable policy - so holding a club no longer needs a
 * release. This list is still the HARD hold: a constant no database write can
 * undo, and the one place a host is taken off the board for good. The two
 * brakes are independent on purpose, and neither weakens the other.
 *
 * THE REGRESSION THIS LIST EXISTS FOR. Taking the club out of FREE_BUY_HOSTS
 * alone was not enough, because that list answers TWO different questions and
 * only one of them changes under a hold:
 *
 *   who do we PUBLISH a board for?   -> FREE_BUY_HOSTS, active hosts only,
 *                                       and of those, only the ones whose
 *                                       fleet policy is not held
 *   whose rows are LEGITIMATE?       -> FREE_BUY_KNOWN_HOSTS, held included
 *
 * auditFreeBuyRow resolves every row's club against the host list and reports
 * `club <id> is not a Free Buy host` when it cannot. The club's already
 * published events do not disappear when the hold lands - measured on
 * production 2026-10-05, 32 Deep Stack rows sat inside the audit's rolling
 * 24h-and-ahead window, the furthest starting 2026-10-07 - so every one of them
 * became a problem, and auditFreeBuyBoardOnce raises a `warning`
 * financial_alerts row saying "The Free Buy board is not what it was specified
 * to be" once the count moves. A deliberate hold must not read as a wrong board.
 *
 * So the entry stays here, with its real shape: `unionId: null`, because Deep
 * Stack is standalone and fn_ca_fund_overlay_on_lock picks the overlay bank by
 * that field alone. Its rows keep being validated against it, including the
 * union_id check. Lifting the hold is moving this entry back into
 * FREE_BUY_HOSTS above - not re-typing it.
 */
export const FREE_BUY_HELD_HOSTS: FreeBuyHost[] = [
  {
    hostId: DSS_CLUB_ID,
    clubId: DSS_CLUB_ID,
    unionId: null,
    label: 'Deep Stack Society',
  },
];

/**
 * Every club that may legitimately own a Free Buy row: published for, or held.
 * This is the list a row's club is resolved against, never the publish list.
 */
export const FREE_BUY_KNOWN_HOSTS: readonly FreeBuyHost[] = [
  ...FREE_BUY_HOSTS,
  ...FREE_BUY_HELD_HOSTS,
];

/**
 * The Free Buy guarantee one host's bank really has to fund each day.
 *
 * A HOST THE BOARD DOES NOT PUBLISH FOR OWES THE BOARD NOTHING (2026-10-12).
 * dailyGuaranteePerHost() is the board's exposure for a host it publishes
 * for. StableHandExecutor.checkBanks used it for EVERY host on the floor, so
 * Deep Stack Society - held off the board since 2026-10-04 and listed in
 * FREE_BUY_HELD_HOSTS, every schedule inactive, no open event - was measured
 * against 1,500 a day it does not owe. When its bank moved to the Midway Union
 * bank on 2026-10-12 ahead of the join Dan decided on 2026-10-11, the runway
 * read 0.0 days and a critical page told an operator to refill a bank that
 * funds nothing. Only FREE_BUY_HOSTS is published for, so only those hosts
 * carry the board's daily guarantee; every other host carries none.
 */
export function dailyGuaranteeForHost(
  hostId: string,
  hosts: readonly FreeBuyHost[] = FREE_BUY_HOSTS
): number {
  return hosts.some((h) => h.hostId === hostId) ? dailyGuaranteePerHost() : 0;
}

/**
 * Minutes of ladder from level 1 up to and including `level`.
 */
export function ladderMinutesThrough(
  ladder: ReadonlyArray<{ durationMinutes?: number }>,
  level: number
): number {
  let total = 0;
  for (let i = 0; i < Math.min(level, ladder.length); i++) {
    total += Number(ladder[i]?.durationMinutes) || 0;
  }
  return total;
}

/**
 * The level count that comes closest to `minutes` of real clock on this
 * ladder. late_reg_levels is what the engine actually enforces; late_reg_mins
 * is the legacy fallback, and the two disagreeing is how an event advertises
 * an hour of late registration and closes it in twenty minutes.
 *
 * Rounds to the NEAREST level rather than truncating: on a turbo whose levels
 * are 4 minutes decaying to 2, truncation loses most of a level every time.
 * A TIE GOES TO THE SHORTER SIDE (strict `<` on the gap, scanning upward), so
 * an event never runs late registration longer than the hour it advertised.
 */
export function lateRegLevelsForMinutes(
  ladder: ReadonlyArray<{ durationMinutes?: number }>,
  minutes: number
): number {
  if (ladder.length === 0 || minutes <= 0) return 1;
  let best = 1;
  let bestGap = Number.POSITIVE_INFINITY;
  for (let level = 1; level <= ladder.length; level++) {
    const gap = Math.abs(ladderMinutesThrough(ladder, level) - minutes);
    if (gap < bestGap) {
      bestGap = gap;
      best = level;
    }
  }
  return best;
}

/**
 * The entrant count at which a tier's own rebuys and add-ons cover its
 * guarantee, so the house funds no overlay at all. Every entrant takes exactly
 * one add-on (35% at once, the rest at the break) and the field averages
 * `rebuysPerEntrant` rebuys inside the hour.
 */
export function freeBuyBreakEvenEntrants(cfg: FreeBuyConfig, rebuysPerEntrant = 1): number {
  const perEntrant = cfg.addOnCost + rebuysPerEntrant * cfg.rebuyCost;
  if (perEntrant <= 0) return Number.POSITIVE_INFINITY;
  return Math.ceil(cfg.guarantee / perEntrant);
}

/* ------------------------------------------------------------------ */
/* THE ROW                                                             */
/* ------------------------------------------------------------------ */

/**
 * The `tournaments` row for one scheduled Free Buy. Pure: the caller supplies
 * the house ladders and the seat clamp, so this module still imports nothing
 * that touches a database and the row can be asserted in a unit test.
 *
 * free_buy = true is the marker the tier-aware pricing trigger reads
 * (fn_freerolls_are_free_buy): a scheduled Free Buy that set its own
 * rebuy_cost keeps it, and every other 0-buy-in MTT is still forced to 1.00.
 * Setting the flag WITHOUT setting rebuy_cost would fall through to the same
 * default, which is why both are written here together.
 */
export function freeBuyTournamentRow(opts: {
  host: FreeBuyHost;
  due: DueFreeBuy;
  blindStructure: unknown[];
  payoutStructure: unknown[];
  payoutPercent?: number;
  tableSize: number;
  lateRegLevels: number;
}): Record<string, unknown> {
  const cfg = freeBuyConfigForSlot(opts.due.slot);
  return withMidwayFreeBuyPolicy({
    club_id: opts.host.clubId,
    union_id: opts.host.unionId,
    name: freeBuyBoardName(opts.due.slot),
    game_type: 'NLH',
    variant: 'freezeout',
    tournament_type: 'MTT',
    // THE FIRST ENTRY IS FREE. Both halves must be 0 or
    // tournaments_free_buy_entry_is_free refuses the row outright.
    buy_in_amount: 0,
    buy_in_fee: 0,
    free_buy: true,
    guaranteed_prize: cfg.guarantee,
    starting_chips: cfg.startingChips,
    max_players: cfg.maxPlayers,
    min_players: cfg.minPlayers,
    table_size: opts.tableSize,
    current_players: 0,
    status: 'REGISTERING',
    blind_structure: opts.blindStructure,
    ...mttSpeedColumns(opts.blindStructure),
    payout_structure: opts.payoutStructure,
    payout_percent: mttPayoutPercent(opts.payoutPercent),
    payout_depth_percent: mttPayoutDepthPercent(opts.payoutPercent),
    start_time: new Date(opts.due.startMs).toISOString(),
    late_reg_levels: opts.lateRegLevels,
    late_reg_mins: cfg.lateRegMinutes,
    is_bounty: false,
    is_pko: false,
    is_mystery_bounty: false,
    bounty_amount: 0,
    // Rebuys and re-entries run for exactly as long as late registration.
    is_rebuy: true,
    is_reentry: true,
    rebuy_cost: cfg.rebuyCost,
    rebuy_chips: cfg.rebuyChips,
    rebuy_levels: opts.lateRegLevels,
    // NULL, not 0: process_tournament_rebuy reads a NOT NULL 0 as
    // "Rebuy limit reached (0 of 0)" and denies every rebuy. Dan set the
    // horse allowance at 0-5 and that is enforced in FreeBuy.horseMayRebuy,
    // not by a column that would also cap humans.
    max_rebuys: null,
    max_reentries: null,
    // ONE add-on, in ONE window that opens at sit-down and closes after the
    // break. addon_from_start is what moves the opening to the start; without
    // it the engine opens 60 seconds of add-on once late reg closes and Dan's
    // "as soon as they sit down" half of the rule never happens.
    add_on_available: true,
    addon_from_start: true,
    addon_cost: cfg.addOnCost,
    addon_chips: cfg.addOnChips,
    addon_levels: 1,
  });
}

/* ------------------------------------------------------------------ */
/* THE AUDIT - one implementation, read by the script and the watcher   */
/* ------------------------------------------------------------------ */

/**
 * A `tournaments` row as the audit needs to see it. Deliberately loose: the
 * row comes from the database, and the point of the audit is to catch a row
 * that is not what the code built.
 */
export interface FreeBuyRowUnderAudit {
  status?: unknown;
  is_pko?: unknown;
  is_bounty?: unknown;
  is_mystery_bounty?: unknown;
  all_in_or_fold?: unknown;
  bounty_amount?: unknown;
  blind_structure?: unknown;
  name?: unknown;
  club_id?: unknown;
  union_id?: unknown;
  start_time?: unknown;
  guaranteed_prize?: unknown;
  buy_in_amount?: unknown;
  buy_in_fee?: unknown;
  starting_chips?: unknown;
  rebuy_cost?: unknown;
  addon_cost?: unknown;
  addon_chips?: unknown;
  addon_from_start?: unknown;
  add_on_available?: unknown;
  is_rebuy?: unknown;
  max_rebuys?: unknown;
  late_reg_mins?: unknown;
  late_reg_levels?: unknown;
  rebuy_levels?: unknown;
}

/**
 * PURE. Everything wrong with one live Free Buy row, in plain sentences.
 *
 * WHY THIS EXISTS SEPARATELY FROM THE UNIT TESTS. The tests pin the row the
 * code BUILDS. This reads the row the database KEPT, and those are different
 * questions: five triggers rewrite a tournament row on the way in, and one of
 * them exists specifically to force every 0-buy-in MTT's rebuy and add-on to
 * 1.00. The whole point of the tier-aware migration is that it must not touch
 * a scheduled Free Buy, and only a real row can show that.
 *
 * Pure so the one-shot script and the engine's own hourly watch cannot drift
 * into two different opinions about what a correct Free Buy looks like.
 */
export function auditFreeBuyRow(
  row: FreeBuyRowUnderAudit,
  // KNOWN, not active: a held host's published rows are still its own. See
  // FREE_BUY_HELD_HOSTS for the alert this default prevents.
  hosts: readonly FreeBuyHost[] = FREE_BUY_KNOWN_HOSTS
): string[] {
  const problems: string[] = [];
  const num = (v: unknown): number => Number(v);
  const startMs = Date.parse(String(row.start_time ?? ''));

  if (!Number.isFinite(startMs)) {
    problems.push('has no readable start time');
    return problems;
  }
  const at = chicagoParts(startMs);
  const slot = slotForChicagoHour(at.hour);
  if (!slot) {
    problems.push(
      `starts at ${at.hour}:${String(at.minute).padStart(2, '0')} Chicago, which is not one of the board slots`
    );
    return problems;
  }
  // An event that started before the board moved ran on the board it was
  // published on, at the top of the hour (FREE_BUY_HALF_HOUR_SLOTS_FROM_MS).
  const ranOnTheHourBoard = startMs < FREE_BUY_HALF_HOUR_SLOTS_FROM_MS && at.minute === 0;
  if (at.minute !== FREE_BUY_SLOT_MINUTE && !ranOnTheHourBoard)
    problems.push(
      `starts at ${at.hour}:${String(at.minute).padStart(2, '0')}, not on the half hour`
    );

  // A date published before the doubled guarantees keeps the one its
  // registrants were offered (FREE_BUY_HALF_HOUR_BOARD_FROM).
  const publishedAtPreviousGuarantee =
    chicagoDayKey(startMs) < FREE_BUY_HALF_HOUR_BOARD_FROM &&
    Number(row.guaranteed_prize) === FREE_BUY_PREVIOUS_GUARANTEES[slot.tier];
  let cfg = publishedAtPreviousGuarantee
    ? { ...FREE_BUY_TIERS[slot.tier], guarantee: FREE_BUY_PREVIOUS_GUARANTEES[slot.tier] }
    : freeBuyConfigForSlot(slot);
  // The owner standardized Midway's structures and reduced three guarantees
  // on October 20. Already-registered events retain their original contract.
  let revisedMidway = false;
  try {
    const ladder =
      typeof row.blind_structure === 'string'
        ? JSON.parse(row.blind_structure)
        : row.blind_structure;
    revisedMidway =
      String(row.club_id) === MIDWAY_UNION_ID &&
      Array.isArray(ladder) &&
      ladder[0]?.smallBlind === 25 &&
      ladder[0]?.bigBlind === 25;
  } catch {
    /* An unreadable ladder cannot claim the revised contract. */
  }
  if (revisedMidway)
    cfg = {
      ...cfg,
      guarantee: MIDWAY_FREE_BUY_GUARANTEES[String(row.name)] ?? cfg.guarantee,
    };
  // Midway's daily rotation (owner 2026-11-04): from the first rotated event
  // on, every Midway slot is audited against its own format. Earlier events
  // keep the contract they were published with (the 2026-11-02 PKO, or the
  // add-on board before it).
  const midway = row.union_id === MIDWAY_UNION_ID || row.club_id === MIDWAY_UNION_ID;
  const rotated = midway && startMs >= MIDWAY_FREE_BUY_ROTATION_FROM_MS;
  const format = rotated ? midwayFreeBuyFormatFor(row.name) : null;
  const bountyOnly = format ? format === 'pko' : midway && row.is_pko === true;
  if (format) cfg = { ...cfg, guarantee: MIDWAY_FREE_BUY_FORMATS[format].guaranteedPrize };
  else if (bountyOnly) cfg = { ...cfg, guarantee: 0 };
  const say = (ok: boolean, msg: string) => {
    if (!ok) problems.push(msg);
  };

  say(num(row.buy_in_amount) === 0 && num(row.buy_in_fee) === 0, 'the first entry is not free');
  say(
    num(row.guaranteed_prize) === cfg.guarantee,
    `guarantee ${row.guaranteed_prize}, the ${slot.tier} tier is ${cfg.guarantee}`
  );
  say(
    num(row.starting_chips) === cfg.startingChips,
    `starting stack ${row.starting_chips}, not ${cfg.startingChips}`
  );

  /* THE LAW CONFLICT, checked on a real row. zz_freerolls_are_free_buy forces
     1.00 unless free_buy is set AND the price is positive. */
  say(
    num(row.rebuy_cost) === cfg.rebuyCost,
    `rebuy ${row.rebuy_cost}, the ${slot.tier} tier is ${cfg.rebuyCost}`
  );
  if (format && format !== 'pko') {
    const p = MIDWAY_FREE_BUY_FORMATS[format];
    if (row.is_pko !== undefined) say(row.is_pko === false, `the ${format} Free Buy is a PKO`);
    if (row.is_mystery_bounty !== undefined)
      say(
        row.is_mystery_bounty === p.isMysteryBounty,
        p.isMysteryBounty
          ? 'the mystery Free Buy is not a mystery bounty'
          : `the ${format} Free Buy is a mystery bounty`
      );
    if (row.is_bounty !== undefined)
      say(row.is_bounty === p.isBounty, `the ${format} Free Buy bounty flag is wrong`);
    say(
      num(row.bounty_amount) === p.bountyAmount,
      `bounty ${row.bounty_amount}, the ${format} Free Buy is ${p.bountyAmount}`
    );
    if (row.all_in_or_fold !== undefined)
      say(
        row.all_in_or_fold === p.allInOrFold,
        p.allInOrFold
          ? 'the all-in-or-fold Free Buy is not all-in-or-fold'
          : `the ${format} Free Buy is all-in-or-fold`
      );
  }
  if (bountyOnly) say(num(row.bounty_amount) === 1, 'initial bounty is not one chip');
  const legacyNoAddonAllowed =
    (bountyOnly || format === 'aiof') &&
    startMs < MIDWAY_FREE_BUY_UNIVERSAL_ADDON_FROM_MS &&
    row.add_on_available === false &&
    row.addon_from_start === false;
  if (!legacyNoAddonAllowed) {
    say(
      num(row.addon_cost) === cfg.addOnCost,
      `add-on ${row.addon_cost}, the ${slot.tier} tier is ${cfg.addOnCost}`
    );
    say(
      num(row.addon_chips) === cfg.addOnChips,
      `the add-on pays ${row.addon_chips} chips, not ${cfg.addOnChips}`
    );

    say(row.addon_from_start === true, 'the add-on does not open at sit-down');
    say(row.add_on_available === true, 'the add-on is switched off');
  }
  say(row.is_rebuy === true, 'rebuys are switched off');
  /* A NOT NULL zero reads as "Rebuy limit reached (0 of 0)" and denies every
     rebuy on the event. */
  say(
    row.max_rebuys === null || row.max_rebuys === undefined,
    `max_rebuys is ${row.max_rebuys}, and a non-null value denies every rebuy`
  );
  say(
    num(row.late_reg_mins) === cfg.lateRegMinutes,
    `late reg ${row.late_reg_mins} minutes, not ${cfg.lateRegMinutes}`
  );
  const inRepeatedLevelTransitionWindow =
    startMs >= FREE_BUY_REPEATED_LEVEL_TRANSITION_FROM_MS &&
    startMs <= FREE_BUY_REPEATED_LEVEL_TRANSITION_TO_MS &&
    num(row.late_reg_levels) === 11 &&
    num(row.rebuy_levels) === 12;
  say(
    num(row.rebuy_levels) === num(row.late_reg_levels) || inRepeatedLevelTransitionWindow,
    'the rebuy period and late registration do not close together'
  );

  const host = hosts.find((h) => h.clubId === String(row.club_id ?? ''));
  if (!host) {
    problems.push(`club ${row.club_id} is not a Free Buy host`);
  } else {
    /* fn_ca_fund_overlay_on_lock chooses the overlay bank by this and by
       nothing else: union_wallets when it is set, clubs.chip_treasury when it
       is not. */
    const uni = (row.union_id ?? null) as string | null;
    say(uni === host.unionId, `union_id is ${uni}, and the overlay bank is chosen by it`);
  }
  return problems;
}

/**
 * PURE. What a whole board should look like, and what is missing from it.
 *
 * `expected` is deliberately the number of slots whose start has ALREADY been
 * inside the publication lead today - not five - because a board read at 09:00
 * has not had a chance to publish the 20:00 event yet, and reporting that as a
 * fault would make the watch cry wolf every morning.
 */
export function auditFreeBuyBoard(
  rows: readonly FreeBuyRowUnderAudit[],
  nowMs: number,
  // Who a board is EXPECTED from: the slot-came-and-went report below.
  hosts: readonly FreeBuyHost[] = FREE_BUY_HOSTS,
  // Whose rows are legitimate: every active host plus every held one, so a
  // hold never turns the club's existing events into a wrong board.
  knownHosts: readonly FreeBuyHost[] = [...hosts, ...FREE_BUY_HELD_HOSTS]
): { problems: string[]; checked: number } {
  const problems: string[] = [];
  const liveRows = rows.filter((r) => {
    const st = String(r.status ?? '')
      .trim()
      .toUpperCase();
    return st !== 'CANCELLED' && st !== 'CANCELED';
  });
  for (const row of liveRows) {
    for (const p of auditFreeBuyRow(row, knownHosts)) {
      problems.push(`${String(row.name ?? 'unnamed')} @ ${String(row.start_time ?? '?')}: ${p}`);
    }
  }

  /* One per host per slot per Chicago day, which is what
     uq_scheduled_tournament_one_live_per_occurrence enforces - this catches the
     case where the index was dropped or the owner changed. */
  const seen = new Map<string, number>();
  for (const row of liveRows) {
    const ms = Date.parse(String(row.start_time ?? ''));
    if (!Number.isFinite(ms)) continue;
    const key = `${String(row.club_id)}|${chicagoParts(ms).hour}|${chicagoDayKey(ms)}`;
    seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  for (const [key, n] of seen) {
    if (n > 1) problems.push(`${n} events share one host, slot and Chicago day (${key})`);
  }

  /* A slot whose publication window has passed and which produced nothing. */
  const today = chicagoDayKey(nowMs);
  for (const host of hosts) {
    for (const slot of FREE_BUY_SLOTS) {
      const startMs = chicagoWallClockToUtcMs(today, slot.chicagoHour, FREE_BUY_SLOT_MINUTE);
      const shouldExist = startMs <= nowMs && nowMs - startMs < 12 * 60 * 60_000;
      if (!shouldExist) continue;
      const key = `${host.clubId}|${slot.chicagoHour}|${today}`;
      if (!seen.has(key)) {
        problems.push(
          `${host.label} published no ${slot.label} for ${today} - the slot came and went`
        );
      }
    }
  }
  return { problems, checked: liveRows.length };
}

export interface CompletedRebuyAddOnAuditRow {
  id: string;
  name?: string | null;
  status?: string | null;
  started_at?: string | null;
  is_rebuy?: boolean | null;
  add_on_available?: boolean | null;
  entries: number;
  addons: number;
}

/**
 * PURE. Flags any completed rebuy tournament starting at or after the universal
 * add-on ruling (owner 2026-12-07) that either disabled add-ons or finished a
 * meaningful field (10+ entries) with zero add-ons.
 */
export function auditCompletedRebuyAddOns(
  rows: readonly CompletedRebuyAddOnAuditRow[],
  minEntries = 10
): string[] {
  const problems: string[] = [];
  for (const row of rows) {
    if (row.is_rebuy !== true) continue;
    if (String(row.status ?? '').toUpperCase() !== 'COMPLETED') continue;
    const startedMs = Date.parse(String(row.started_at ?? ''));
    if (Number.isFinite(startedMs) && startedMs < MIDWAY_FREE_BUY_UNIVERSAL_ADDON_FROM_MS) {
      continue;
    }
    const label = `${String(row.name ?? 'unnamed')} (${row.id.slice(0, 8)})`;
    if (row.add_on_available !== true) {
      problems.push(`${label}: completed rebuy tournament had add_on_available=false`);
      continue;
    }
    if (row.entries >= minEntries && row.addons <= 0) {
      problems.push(
        `${label}: completed rebuy tournament had 0 add-ons across ${row.entries} entries`
      );
    }
  }
  return problems;
}
