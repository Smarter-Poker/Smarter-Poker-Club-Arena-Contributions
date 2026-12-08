import { withReducedTournamentGuarantee } from './TournamentGuaranteePolicy.js';
import { satelliteEntryValue } from './satelliteEntryValue.js';
import {
  isUnlimitedMtt,
  isPersistedUnlimitedMtt,
  isPersistedSeatFirst,
  readPersistedTournamentFormatContract,
} from '../tournament/tournamentEntryCapacity.js';
import { validateMttBlindStructure } from '../domain/tournamentBlindContract.js';
/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * SCHEDULED TOURNAMENT SERVICE — data-driven recurring MTT spawner (2026-08-22)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Reads `tournament_schedules` (migration 20260822100100) and creates
 * `tournaments` rows from each schedule's `config` (fn_create_tournament
 * p_config key shapes). Complements — does not replace —
 * TournamentRecurringService, whose hardcoded hour blocks stay exactly as they
 * are; this service only acts on rows a human wrote into the database.
 *
 * Three duties, all inside one 60-second poll:
 *
 *   TIMED    days_of_week + start_times_utc: spawn each instance ~30 minutes
 *            ahead of its start so it shows in the lobby, with a 5-minute
 *            catch-up window behind `now` so a reboot straddling a start time
 *            still creates the event. Dedupe through
 *            tournament_schedule_spawns(spawn_key UNIQUE) so a crashed or
 *            double-running spawner can never create the same instance twice.
 *
 *   INTERVAL interval_minutes with no start times: keep at most ONE live
 *            instance per schedule; respawn interval_minutes after the
 *            previous instance ended.
 *
 *   RESTART  manual tournaments (schedule_id IS NULL) that completed with
 *            restart_every_minutes set are cloned column-for-column so the
 *            event repeats without a schedule row.
 *
 * FAIL-CLOSED THROUGHOUT: any read error, unparseable config, or unresolvable
 * satellite target skips THAT spawn and never breaks the loop. A skipped spawn
 * is retried on the next poll (its spawn key is only claimed after the config
 * validates), so a transient error costs one minute, not the event.
 */

import { supabase } from './supabase.js';
import { isMaintenanceFrozen } from '../maintenance/freezeState.js';
import {
  shouldRebuildMidwayOccurrence,
  type MidwayOccurrenceUnderReview,
} from '../tournament/midwayFreeBuyPolicy.js';
import { reportError } from './errorReporter.js';
import { raiseFinancialAlert } from './financialAlerts.js';
import { isGuaranteeBankRefusal } from '../domain/guaranteeBankRefusal.js';
import { GuaranteeRefusalBackoff } from './guaranteeRefusalBackoff.js';
import { buyInFor, freeBuyColumns, rakeRateFor, wholeChips } from '../config/buyIn.js';
import {
  DIAMOND_HOUSE_AVAILABLE_RPC,
  DIAMOND_SPAWN_RPC,
  diamondSpawnConfig,
  DIAMOND_ARENA_DIAMONDS_PER_CHIP,
  isDiamondArenaClubRow,
  readDiamondSpawnAnswer,
} from './diamondScheduledSpawn.js';
import { mttBountyAmount } from '../tournament/mttBountyAllocation.js';
import { withMidwayStructure } from '../tournament/midwayStructurePolicy.js';
import { ORPHAN_SPAWN_SWEEP_MS, sweepOrphanSpawnClaims } from './orphanSpawnClaims.js';
import { withBountyRebuyUntilRegistrationCloses } from '../tournament/bountyRebuyPolicy.js';
import { withMysteryBountyTerms } from '../tournament/mysteryBountyTerms.js';
import { withLockedLevelClock } from '../tournament/lockedLevelClock.js';
import { mysteryBountyCreationColumns } from '../domain/mysteryBountyCreation.js';
import {
  TournamentRecurringService,
  MTT_PRESTART_RAMP_MS,
  fixedBoardTemplate,
  fixedFreeBuyRow,
  recurringMttRow,
  MTT_PUBLISH_LEAD_MS,
  mttHorsePrestartWindowMs,
  satelliteSourceIsSupported,
  satelliteTargetIsDeliverable,
  type SatelliteTargetRow,
} from './TournamentRecurringService.js';
import {
  MTT_BLIND_PRESETS,
  mttSpeedColumns,
  mttPayoutPercent,
  nonMttPayoutPercent,
  mttPayoutDepthPercent,
  mttLateRegistrationMinutes,
} from '../tournament/mttStructurePolicy.js';
import { SPIN_SEATS, SPIN_TIERS, spinBlindsForLevel } from '../config/spinSpec.js';
import { localDateIn, zonedStartUtc } from './scheduleWallClock.js';
import { dailyWindowCarveOut, tournamentStartAllowed } from '../maintenance/dailyWindow.js';
import {
  FIXED_BOARD_RESYNC_MS,
  isRetiredMidwayBoardEvent,
  planFixedBoardSync,
  type ExistingFixedBoardRow,
} from '../config/fixedBoard.js';
import {
  HEADS_UP_BLIND_STRUCTURE,
  HEADS_UP_PAYOUTS,
  HEADS_UP_SEATS,
} from '../config/headsUpSpec.js';

// ═══════════════════════════════════════════════════════════════════════════════
// TYPES
// ═══════════════════════════════════════════════════════════════════════════════

/** How close to its start a refused occurrence must be before it pages. */
export const MISSED_OCCURRENCE_PAGE_WITHIN_MS = 60 * 60_000;
export const MISSED_OCCURRENCE_SOURCE = 'ScheduledTournaments.occurrence_not_created';

/** A refusal pages only when the occurrence is due within the hour or overdue. */
export function occurrenceKey(scheduleId: string, startTime: Date): string {
  return `${scheduleId}:${startTime.toISOString()}`;
}

export function missedOccurrenceIsPageable(startTime: Date, now: Date): boolean {
  return startTime.getTime() - now.getTime() <= MISSED_OCCURRENCE_PAGE_WITHIN_MS;
}

export interface TournamentScheduleRow {
  id: string;
  union_id: string | null;
  club_id: string;
  name: string;
  active: boolean;
  days_of_week: number[]; // 0=Sunday .. 6=Saturday, UTC (or local, see time_zone)
  start_times_utc: string[]; // 'HH24:MI', UTC (or local wall clock, see time_zone)
  interval_minutes: number | null;
  config: Record<string, unknown> | string;
  /**
   * IANA zone (migration 20260924045822). NULL or absent: the days and times
   * are UTC, exactly as before. Set: they are the wall-clock weekday and time
   * in this zone, converted per occurrence by scheduleWallClock.zonedStartUtc.
   */
  time_zone?: string | null;
}

/** The club columns a scheduled spawn reads: its bank and its arena identity. */
interface ScheduleClubRow {
  id?: string;
  chip_treasury?: number | string | null;
  union_id?: string | null;
  asset?: string | null;
  is_platform?: boolean | null;
}

interface SpawnDue {
  spawnKey: string;
  startTime: Date;
  /** The schedule's own calendar date of this occurrence (UTC for a NULL zone). */
  localDate: string;
}

const POLL_INTERVAL_MS = 60 * 1000;
/**
 * Live = a player can join it or it is still playing/settling. BAGGED is a
 * multi-day event between two days: still playing, never a finished instance.
 */
const LIVE_STATUSES = ['REGISTERING', 'RUNNING', 'BAGGED', 'COMPLETING'];

/** How far behind `now` a scheduled time still spawns (boot catch-up). */
export const TIMED_WINDOW_PAST_MS = 5 * 60 * 1000;
/**
 * How far ahead of `now` an instance is created so it appears in the lobby.
 *
 * WAS 30 MINUTES, AND THAT IS WHY THE BOARD LOOKED EMPTY (Dan, 2026-08-23:
 * "there are currently no mtt's built, scheduled or running"). Thirty-eight
 * schedules were live and firing exactly on time, but each event only existed
 * for the half hour before it started — and since a full field starts on the
 * minute and plays out fast, a player looking at the lobby at any given
 * moment saw two joinable MTTs out of thirty-eight schedules. The schedule
 * was real; the LOBBY was empty, which for a player is the same thing.
 *
 * A day's look-ahead publishes the whole card the way a real room does:
 * tomorrow's events are on the board tonight, with their buy-ins, guarantees
 * and start times, and a player can register whenever they like.
 *
 * (That paragraph used to end "and `spawnAheadMinutes` still OVERRIDES per
 * schedule". It does not, any more, and leaving the sentence here would be an
 * invitation to restore the exact bug documented under spawnAheadMsFor below:
 * every live schedule carries 1440, so an override that wins outright pins the
 * whole platform to a 24-hour board no matter what this constant says. It
 * raises the floor now. The Sunday Major's week still wins because a week is
 * LONGER, which was always the only case that mattered.)
 *
 * NOW 72 HOURS (Dan 2026-08-26: "USE 72H/6 DAY FOR $200 BUY IN
 * OR MORE", revising the 48 hours he first asked for). The lobby cannot list a row that does
 * not exist, so every client-side attempt to widen the board was capped by
 * THIS constant -- with 60 active schedules the board carried one day of card
 * and looked, correctly, like a room with almost nothing on tomorrow.
 *
 * PARITY: `src/utils/tournamentScheduleWindow.ts` holds the same two numbers
 * for the client, and `tests/unit/scheduleWindowParity.test.ts` fails if they
 * drift. They are duplicated rather than imported because `server/` compiles
 * standalone -- the same arrangement RakeConfig has.
 */
export const TIMED_WINDOW_AHEAD_MS = 72 * 60 * 60 * 1000;

/**
 * Total buy-in ABOVE which a schedule publishes on the long window instead.
 *
 * Dan 2026-08-26: "ANY TOURNAMENT WITH A BUY IN OF MORE THEN 200 THAT IS ON
 * THE SCHEDULE CAN BE SHOWN 6 DAYS OUT." Strictly greater than, so a flat 200
 * chip event is a 48-hour event. Measured on the TOTAL a player pays, which
 * for a schedule is `cfg.buyIn` before the prize/fee split -- the two columns
 * the lobby adds back together.
 */
export const FEATURE_BUYIN_THRESHOLD = 200;
/* INCLUSIVE since 2026-08-26 ("$200 BUY IN OR MORE"). The first pass used a
   strict `>`, which put a flat 200 event — the Sunday Deep Stack's exact
   price — on the short window. */
export const FEATURE_WINDOW_AHEAD_MS = 6 * 24 * 60 * 60 * 1000;

/**
 * The look-ahead for one schedule.
 *
 * `spawnAheadMinutes` RAISES THE FLOOR. IT DOES NOT LOWER IT.
 *
 * THIS IS THE WHOLE FIX, AND THE FIRST VERSION OF IT WAS DEAD CODE. The
 * override used to win outright, on the reasoning that a flagship sets it to a
 * week so its satellites can resolve the target all week. That reasoning is
 * sound in ONE direction only, and the data says so plainly: every one of the
 * 60 active schedules on this platform carries `spawnAheadMinutes: 1440`,
 * written when 24 hours WAS the house window. An override that wins outright
 * therefore means all 60 schedules keep publishing 24 hours of card no matter
 * what TIMED_WINDOW_AHEAD_MS says -- the constant would have moved to 48, CI
 * would have gone green, the PR would have merged, and Dan's board would have
 * looked exactly as empty as it did before.
 *
 * The house window is a FLOOR: "it should be displaying all events that are
 * scheduled over the next 48 hours" is not a default to be opted out of. A
 * schedule may ask for MORE (the Sunday Major's 10080 still wins, because it
 * is larger). It may not ask for less.
 *
 * An out-of-range or unreadable override is ignored entirely rather than
 * clamped, which is the same fail-closed choice the rest of this file makes.
 */
export function spawnAheadMsFor(cfg: Record<string, unknown>): number {
  const byRule =
    wholeChips(cfg.buyIn) >= FEATURE_BUYIN_THRESHOLD
      ? FEATURE_WINDOW_AHEAD_MS
      : TIMED_WINDOW_AHEAD_MS;

  const explicit = Number(cfg.spawnAheadMinutes);
  if (Number.isFinite(explicit) && explicit >= 30 && explicit <= 10_080) {
    return Math.max(byRule, Math.round(explicit) * 60_000);
  }
  return byRule;
}
/** Owner October 28: spawn-time seeding shares the T-10 MTT clock. */
export const HORSE_SEED_WITHIN_MS = MTT_PRESTART_RAMP_MS;

// ═══════════════════════════════════════════════════════════════════════════════
// PURE SCHEDULING LOGIC — exported so the matching rules are testable with no DB
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Every (day, time) instance of a timed schedule whose scheduled datetime falls
 * inside [now - TIMED_WINDOW_PAST_MS, now + TIMED_WINDOW_AHEAD_MS].
 *
 * Candidate dates cover yesterday/today/tomorrow (UTC) because the look-ahead
 * window can cross midnight in either direction — a 23:50 check must still see
 * tomorrow's 00:15 event when tomorrow is a scheduled day, and vice versa.
 *
 * The spawn key is `${schedule.id}:${yyyy-mm-dd}:${HH:MM}` in UTC, so the same
 * instance computes the same key on every process that ever looks at it.
 *
 * A ZONED schedule (time_zone set) reads days and times on the zone's own
 * calendar and converts each occurrence with zonedStartUtc (the one rule,
 * daylight-saving gap and overlap included). Its key is the same shape on the
 * LOCAL calendar - `${id}:${local date}:${local HH:MM}` - so each local start
 * has one identity: a fall-back day that reads 01:30 twice still has exactly
 * one key for it, and the UNIQUE(spawn_key) claim admits it once. An unknown
 * zone throws (RangeError) rather than guessing UTC: the caller's
 * per-schedule catch reports it and the schedule spawns nothing.
 */
export function timedSpawnsDue(
  schedule: Pick<TournamentScheduleRow, 'id' | 'days_of_week' | 'start_times_utc' | 'time_zone'>,
  now: Date,
  aheadMs: number = TIMED_WINDOW_AHEAD_MS
): SpawnDue[] {
  const due: SpawnDue[] = [];
  const times = schedule.start_times_utc ?? [];
  const days = new Set(schedule.days_of_week ?? []);
  if (times.length === 0 || days.size === 0) return due;
  if (schedule.time_zone) {
    return zonedSpawnsDue(schedule.id, schedule.time_zone, days, times, now, aheadMs);
  }

  // The candidate-day span must cover the whole look-ahead window: a schedule
  // with a multi-day spawnAheadMinutes (flagships that open registration days
  // early so satellites can resolve them) needs future days, not just
  // yesterday/today/tomorrow.
  const aheadDays = Math.max(1, Math.ceil(aheadMs / 86_400_000));
  const dayOffsets: number[] = [-1];
  for (let d = 0; d <= aheadDays; d++) dayOffsets.push(d);

  for (const dayOffset of dayOffsets) {
    const day = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + dayOffset)
    );
    if (!days.has(day.getUTCDay())) continue;
    for (const tm of times) {
      const m = /^([01][0-9]|2[0-3]):([0-5][0-9])$/.exec(String(tm));
      if (!m) continue; // malformed time — fail closed on this entry
      const at = new Date(
        Date.UTC(
          day.getUTCFullYear(),
          day.getUTCMonth(),
          day.getUTCDate(),
          Number(m[1]),
          Number(m[2])
        )
      );
      const delta = at.getTime() - now.getTime();
      if (delta < -TIMED_WINDOW_PAST_MS || delta > aheadMs) continue;
      due.push({
        spawnKey: `${schedule.id}:${at.toISOString().slice(0, 10)}:${m[1]}:${m[2]}`,
        startTime: at,
        localDate: at.toISOString().slice(0, 10),
      });
    }
  }
  return due;
}

/**
 * A schedule's pending time change (2026-10-16): the times it ran at before
 * (`previousStartTimes`, 'HH:MM' on the schedule's own calendar) and the
 * first calendar date the new start_times_utc may take (`startTimesEffectiveFrom`,
 * 'YYYY-MM-DD'). Null when the config carries none or carries it malformed.
 */
export interface ScheduleTimeChange {
  previous: string[];
  from: string;
  /**
   * The timetable before `previous` (`retiredStartTimes`, 2026-10-16): a date
   * that already has an occurrence at one of these was planned under that
   * older timetable and takes nothing more. Absent when the schedule has
   * moved only once.
   */
  retired?: string[];
}

const HH_MM = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;

export function scheduleTimeChange(
  cfg: Record<string, unknown>,
  currentTimes: readonly string[] = []
): ScheduleTimeChange | null {
  const prev = cfg.previousStartTimes;
  const from = cfg.startTimesEffectiveFrom;
  // An EMPTY previous list is a schedule that did not exist before `from`
  // (2026-10-16): a new event that must not start on dates already planned
  // under the old timetable. Absent, by contrast, means no change at all.
  if (!Array.isArray(prev) || typeof from !== 'string') return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from)) return null;
  const previous = prev.map(String).filter((t) => HH_MM.test(t));
  if (previous.length !== prev.length) return null;
  const rawRetired = cfg.retiredStartTimes;
  if (rawRetired === undefined) return { previous, from };
  if (!Array.isArray(rawRetired)) return null;
  const retiredAll = rawRetired.map(String);
  if (!retiredAll.every((t) => HH_MM.test(t))) return null;
  // A retired time that is also a current one says nothing about which
  // timetable a date was planned under, so it never freezes a date.
  const current = new Set([...previous, ...currentTimes.map(String)]);
  const retired = retiredAll.filter((t) => !current.has(t));
  return retired.length > 0 ? { previous, from, retired } : { previous, from };
}

/**
 * Every old-time spawn key on each calendar date the look-ahead touches, the
 * whole date and not just its due part, so a date whose earlier old-time
 * occurrence already ran still reads as "on the old times".
 */
export function previousDayKeys(
  scheduleId: string,
  change: ScheduleTimeChange,
  due: readonly SpawnDue[]
): string[] {
  const dates = [...new Set(due.map((d) => d.localDate))];
  const times = [...change.previous, ...(change.retired ?? [])];
  return dates.flatMap((date) => times.map((tm) => `${scheduleId}:${date}:${tm}`));
}

/**
 * PURE. Which occurrences to spawn across a time change: a date before
 * `from`, or a date with any old-time occurrence already claimed, keeps the
 * old times; every other date takes the new ones. One date is never on both,
 * and a date that already ran on the retired timetable takes neither.
 */
export function resolveTimeChange(
  dueNew: readonly SpawnDue[],
  duePrev: readonly SpawnDue[],
  change: ScheduleTimeChange,
  claimed: ReadonlySet<string>,
  scheduleId: string
): SpawnDue[] {
  const onOld = (date: string) =>
    date < change.from || change.previous.some((tm) => claimed.has(`${scheduleId}:${date}:${tm}`));
  // A date that already ran on the retired timetable is finished planning.
  const onRetired = (date: string) =>
    (change.retired ?? []).some((tm) => claimed.has(`${scheduleId}:${date}:${tm}`));
  return [
    ...duePrev.filter((d) => !onRetired(d.localDate) && onOld(d.localDate)),
    ...dueNew.filter((d) => !onRetired(d.localDate) && !onOld(d.localDate)),
  ].sort((a, b) => a.startTime.getTime() - b.startTime.getTime());
}

/**
 * A PRE-SPAWNED OCCURRENCE FOLLOWS ITS SCHEDULE (2026-10-17).
 *
 * resolveTimeChange above stops a time change from doubling the board, but it
 * does so by leaving every date that already holds an old-time occurrence ON
 * the old times. That is exactly what paged Dan on 2026-10-17: #7173 moved
 * the five Free Buy schedules to :30 Chicago, and the 28 occurrences already
 * spawned for 10-17..19 sat at :00 for up to three days with nothing in the
 * engine to move them. Migration 20261017105003 moved those 28 by hand; a
 * data migration needed twice for one cause was never a fix (CLAUDE.md
 * 10.11), so the board writer now conforms its own pre-spawned occurrences.
 *
 * PURE. Pairs each date's claimed OLD-time keys with the schedule's NEW
 * times, positionally on the two sorted lists, and plans a move for each:
 * the occurrence's start_time to the new slot's instant and its spawn key to
 * the new spelling. Fail-closed throughout:
 *
 *   - old and new time lists of different lengths are ambiguous: no plan;
 *   - a date before the change, or already run on a retired timetable, keeps
 *     its old times exactly as resolveTimeChange reads them;
 *   - a slot whose new spelling is already claimed is never overwritten;
 *   - a new slot closer than CONFORM_MIN_LEAD_MS is too late to move onto.
 *
 * What qualifies the TOURNAMENT itself (pre-start by the same lead, pool not
 * finalized, ANNOUNCED/REGISTERING) is checked against rows by
 * conformClaimedOccurrences, not here. The guarantee is NEVER part of a
 * conform: trg_freeze_registered_tournament_settlement_contract froze it at
 * the first entrant, correctly, and the engine honors that contract exactly
 * as migration 20261017105003 did.
 */
export const CONFORM_MIN_LEAD_MS = 20 * 60_000;
/** At most this many occurrence moves per schedule per poll. */
export const OCCURRENCE_CONFORM_MAX_PER_POLL = 40;

export interface OccurrenceConformPlan {
  oldKey: string;
  newKey: string;
  newStart: Date;
}

/** The UTC instant of `tm` on `localDate` for a schedule's calendar. */
function slotStartUtc(localDate: string, tm: string, zone: string | null | undefined): Date {
  return zone ? zonedStartUtc(localDate, tm, zone) : new Date(`${localDate}T${tm}:00.000Z`);
}

export function planOccurrenceConform(
  schedule: Pick<TournamentScheduleRow, 'id' | 'start_times_utc' | 'time_zone'>,
  change: ScheduleTimeChange,
  claimed: ReadonlySet<string>,
  dates: readonly string[],
  now: Date
): OccurrenceConformPlan[] {
  const out: OccurrenceConformPlan[] = [];
  const newTimes = [...(schedule.start_times_utc ?? [])]
    .map(String)
    .filter((t) => HH_MM.test(t))
    .sort();
  const oldTimes = [...change.previous].sort();
  if (newTimes.length === 0 || newTimes.length !== oldTimes.length) return out;
  const retired = change.retired ?? [];
  for (const date of [...new Set(dates)].sort()) {
    if (date < change.from) continue; // planned under the old timetable, stays
    if (retired.some((tm) => claimed.has(`${schedule.id}:${date}:${tm}`))) continue;
    for (let i = 0; i < oldTimes.length; i++) {
      if (oldTimes[i] === newTimes[i]) continue; // this slot did not move
      const oldKey = `${schedule.id}:${date}:${oldTimes[i]}`;
      if (!claimed.has(oldKey)) continue;
      const newKey = `${schedule.id}:${date}:${newTimes[i]}`;
      if (claimed.has(newKey)) continue; // a twin exists; never overwrite a claim
      const newStart = slotStartUtc(date, newTimes[i], schedule.time_zone);
      if (newStart.getTime() - now.getTime() < CONFORM_MIN_LEAD_MS) continue;
      out.push({ oldKey, newKey, newStart });
    }
  }
  return out;
}

/** timedSpawnsDue for a schedule whose days and times are in `zone`. */
function zonedSpawnsDue(
  scheduleId: string,
  zone: string,
  days: Set<number>,
  times: string[],
  now: Date,
  aheadMs: number
): SpawnDue[] {
  const due: SpawnDue[] = [];
  // Local calendar days from yesterday through the end of the look-ahead; one
  // extra day because a spring-forward inside the window advances the wall
  // clock an hour further than elapsed time.
  const today = localDateIn(now, zone);
  const todayMs = Date.parse(`${today}T00:00:00.000Z`);
  const aheadDays = Math.max(1, Math.ceil(aheadMs / 86_400_000)) + 1;
  for (let dayOffset = -1; dayOffset <= aheadDays; dayOffset++) {
    const day = new Date(todayMs + dayOffset * 86_400_000);
    if (!days.has(day.getUTCDay())) continue;
    const localDate = day.toISOString().slice(0, 10);
    for (const tm of times) {
      const m = /^([01][0-9]|2[0-3]):([0-5][0-9])$/.exec(String(tm));
      if (!m) continue; // malformed time - fail closed on this entry
      const at = zonedStartUtc(localDate, `${m[1]}:${m[2]}`, zone);
      const delta = at.getTime() - now.getTime();
      if (delta < -TIMED_WINDOW_PAST_MS || delta > aheadMs) continue;
      due.push({
        spawnKey: `${scheduleId}:${localDate}:${m[1]}:${m[2]}`,
        startTime: at,
        localDate,
      });
    }
  }
  return due;
}

/**
 * INTERVAL mode decision. One live instance at a time; a new one is due only
 * when the previous instance has been over for interval_minutes — or
 * immediately, if the schedule has never spawned at all. An instance that
 * exists but has no known end time is AMBIGUOUS, and ambiguity fails closed.
 */
export function intervalRespawnDue(args: {
  hasLive: boolean;
  everSpawned: boolean;
  lastEndedAt: Date | null;
  intervalMinutes: number;
  now: Date;
}): boolean {
  if (args.hasLive) return false;
  if (!args.everSpawned) return true;
  if (!args.lastEndedAt) return false;
  return args.now.getTime() >= args.lastEndedAt.getTime() + args.intervalMinutes * 60_000;
}

/** Dedupe key for an interval spawn: stable within the epoch minute. */
export function intervalSpawnKey(scheduleId: string, now: Date): string {
  return `${scheduleId}:interval:${Math.floor(now.getTime() / 60_000)}`;
}

// ═══════════════════════════════════════════════════════════════════════════════
// CONFIG → tournaments ROW MAPPING
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * The minimum lead a RESTARTED clone is published with, in ms.
 *
 * A clone with no guarantee keeps the historic two-minute floor - it cannot
 * overlay, and a quick restart is what keeps the board from going quiet. A
 * clone that inherited a guarantee gets the full MTT_PUBLISH_LEAD_MS, because
 * that is the window HorseOverlayGuard (2-minute poll) and MttPrestartRamp
 * (45-second tick) need in order to fill it before the gun.
 */
export const RESTART_MIN_LEAD_MS = 2 * 60 * 1000;

export function restartLeadMsFor(guaranteedPrize: number): number {
  return Number(guaranteedPrize) > 0 ? MTT_PUBLISH_LEAD_MS : RESTART_MIN_LEAD_MS;
}

/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  REPEATS WEEKLY (Dan 2026-09-03): "ALL MTT'S SHOULD BE ON A RECURRING WEEKLY
 *  CYCLE ... ADDED TO THE 'CREATE EVENT' FUNCTIONALITY ... AS A CHECK BOX"
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * The house programme already repeats weekly through tournament_schedules
 * (days_of_week + start_times_utc). A club owner's own event, created through
 * Create Event, repeats through `restart_every_minutes`: when the instance
 * completes, maybeRestartTournament clones it. That interval was capped at a
 * day (1440), so a weekly event was not expressible. The cap is now a week,
 * and the Create Event checkbox writes exactly RESTART_WEEKLY_MINUTES.
 *
 * A WEEKLY CLONE IS ANCHORED TO THE START, NOT THE END. The sub-daily rule -
 * next start = ended_at + interval - is right for a board that respawns
 * thirty minutes after it finishes, and wrong for a Sunday 5 PM event: the
 * event runs three hours, so "ended + a week" is next Sunday at 8 PM, and the
 * week after that at 11 PM. Every weekly clone therefore takes the LAST
 * start_time plus the interval, which is the same weekday at the same time,
 * however long the event ran. Anything below a day keeps the old rule.
 */
export const RESTART_WEEKLY_MINUTES = 7 * 24 * 60;
export const RESTART_MAX_MINUTES = RESTART_WEEKLY_MINUTES;
export const RESTART_ANCHOR_TO_START_FROM_MINUTES = 24 * 60;

/**
 * When the clone of a restart-every event starts. Pure, so the weekday-and-time
 * anchoring is pinned by a test rather than by a Sunday.
 */
export function restartCloneStartMs(args: {
  restartMinutes: number;
  endedAtMs: number;
  startTimeMs: number | null;
  nowMs: number;
  guaranteedPrize: number;
  /** A scheduled MTT must exist for its owner-defined signup window. */
  prestartLeadMs?: number;
}): number {
  const { restartMinutes, endedAtMs, startTimeMs, nowMs, guaranteedPrize } = args;
  const intervalMs = Math.max(0, restartMinutes) * 60 * 1000;
  const floor =
    nowMs +
    Math.max(
      restartLeadMsFor(guaranteedPrize),
      Number.isFinite(args.prestartLeadMs) ? Math.max(0, Number(args.prestartLeadMs)) : 0
    );
  const anchorToStart =
    restartMinutes >= RESTART_ANCHOR_TO_START_FROM_MINUTES &&
    startTimeMs !== null &&
    Number.isFinite(startTimeMs);
  if (!anchorToStart) return Math.max(floor, endedAtMs + intervalMs);
  // The same weekday and time, stepped forward past now if the instance ran
  // long or the clone is being made late.
  let next = (startTimeMs as number) + intervalMs;
  while (next < floor) next += intervalMs;
  return next;
}

/** Canonical engine games plus legacy aliases retained in saved schedules. */
const GAME_TYPE_MAP: Record<string, string> = {
  nlh: 'NLH',
  plo: 'PLO4',
  plo4: 'PLO4',
  plo5: 'PLO5',
  plo6: 'PLO6',
  plo8: 'PLO8',
  shortdeck: 'SHORT_DECK',
  short_deck: 'SHORT_DECK',
  flh: 'FLH',
  flo8: 'FLO8',
};

const KNOWN_TYPES = new Set([
  'freezeout',
  'mtt',
  'bounty',
  'progressive_bounty',
  'mystery_bounty',
  'satellite',
  'sng',
  'spin',
  'xmtt',
  'mtt_freezeout',
  'mtt_free_buy',
  'mtt_rebuy',
  'mtt_reentry',
  'rebuy',
  'reentry',
  'progressive',
  'pko',
  'mystery',
  'hu_sng',
  'heads_up',
]);

/** Mystery bounty multiplier bounds — identical to TournamentRecurringService. */
const MYSTERY_MIN_MULT = 0.5;
const MYSTERY_MAX_MULT = 13;

/**
 * Named blind presets, resolvable from a schedule config as `blindPreset`, so
 * seed rows and the schedule UI can say "STANDARD" instead of embedding a
 * structure array. TURBO/STANDARD/HYPER_TURBO mirror the arrays
 * TournamentRecurringService has always used; SLOW/DEEP are the slow-structure
 * additions (12-minute early levels, extra depth). An explicit
 * `blindStructure` array in the config always wins over the preset.
 */
export const SCHEDULE_BLIND_PRESETS = MTT_BLIND_PRESETS;

/** Named payout presets, resolvable as `payoutPreset`. */
export const SCHEDULE_PAYOUT_PRESETS: Record<
  string,
  Array<{ place: number; percentage: number }>
> = {
  THREE: [
    { place: 1, percentage: 50 },
    { place: 2, percentage: 30 },
    { place: 3, percentage: 20 },
  ],
  FIVE: [
    { place: 1, percentage: 40 },
    { place: 2, percentage: 25 },
    { place: 3, percentage: 18 },
    { place: 4, percentage: 10 },
    { place: 5, percentage: 7 },
  ],
  NINE: [
    { place: 1, percentage: 30 },
    { place: 2, percentage: 20 },
    { place: 3, percentage: 15 },
    { place: 4, percentage: 10 },
    { place: 5, percentage: 8 },
    { place: 6, percentage: 6 },
    { place: 7, percentage: 5 },
    { place: 8, percentage: 3.5 },
    { place: 9, percentage: 2.5 },
  ],
  WINNER_TAKE_ALL: [{ place: 1, percentage: 100 }],
  HEADS_UP: [{ place: 1, percentage: 100 }],
};

function clampInt(v: unknown, lo: number, hi: number, dflt: number): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return dflt;
  return Math.min(hi, Math.max(lo, Math.round(n)));
}

function asBool(v: unknown): boolean {
  return v === true || v === 'true';
}

// ═══════════════════════════════════════════════════════════════════════════════
// SERVICE
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * PURE. The row for one occurrence of a fixed-board schedule (Dan 2026-10-15,
 * "PUT THEM ON A HARD CODED SCHEDULE"). `cfg.fixedBoard` names the template:
 * a Free Buy slot ("Prime Time Free Buy (NLH)"), a lobby MTT ("Night Owl
 * Special (NLH)") or a union MTT ("Union Grand Championship (NLH)"). Null for
 * a name that is none of those, so the occurrence is refused and paged rather
 * than guessed.
 */
export function fixedBoardRow(
  schedule: Pick<TournamentScheduleRow, 'id' | 'club_id' | 'union_id' | 'name'>,
  cfg: Record<string, unknown>,
  startTime: Date
): Record<string, unknown> | null {
  const name = typeof cfg.fixedBoard === 'string' ? cfg.fixedBoard.trim() : '';
  if (!name) return null;
  if (
    isRetiredMidwayBoardEvent(schedule.club_id, name) ||
    isRetiredMidwayBoardEvent(schedule.union_id, name)
  )
    return null;
  const unionId = schedule.union_id ?? null;
  const freeBuy = fixedFreeBuyRow(name, startTime, {
    clubId: schedule.club_id,
    unionId,
    label: schedule.name,
  });
  if (freeBuy) return withMidwayStructure({ ...freeBuy, schedule_id: schedule.id }, cfg);
  const template = fixedBoardTemplate(name);
  if (!template) return null;
  const row = recurringMttRow(template.config, startTime, {
    clubId: schedule.club_id,
    unionId,
    xmtt: template.kind === 'union_mtt',
  });
  return withMidwayStructure({ ...row, schedule_id: schedule.id }, { ...template.config, ...cfg });
}

export class ScheduledTournamentService {
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  /**
   * When this process last confirmed tournament_schedules holds the
   * hard-coded board (syncFixedBoard). 0 = never: the first poll writes it,
   * and every FIXED_BOARD_RESYNC_MS after that it is written again, so a row
   * edited or switched off after boot cannot stay wrong until the next release.
   */
  private fixedBoardSyncedAt = 0;
  private orphanClaimsSweptAt = 0;
  /** Orphaned spawn claims by first sighting (orphanSpawnClaims.ts). */
  private readonly orphanClaimsSeen = new Map<string, number>();
  private isRunning = false;
  /** Re-entrancy guard: a slow poll must never overlap the next tick. */
  private polling = false;
  /** Polls already admitted before the timer fence, joined before stop resolves. */
  private readonly lifecycleJobs = new Set<Promise<unknown>>();
  private lifecycleGeneration = 0;
  private stopOperation: Promise<void> | null = null;
  /**
   * Horse seeding + count repair, reused rather than re-implemented:
   * topUpWithHorses registers through fn_register_horse_for_tournament (real
   * buy-in, rake row, prize-pool contribution) and rewrites current_players
   * from the authoritative tournament_players count. The instance is never
   * start()ed — only its public top-up entry point is used.
   */
  private readonly horseSeeder = new TournamentRecurringService();

  /**
   * Schedules already refused for naming a seat-first format, so the refusal
   * is reported once rather than on every poll of a schedule that will never
   * be spawnable.
   */
  private readonly refusedSeatFirstSchedules = new Set<string>();

  /**
   * Refused guaranteed spawns wait until the answer can have changed: the
   * funding bank grew by the refusal's shortfall, or a 5-to-30-minute recheck
   * passed. See guaranteeRefusalBackoff.ts. The database stays the judge.
   */
  private readonly guaranteeBackoff = new GuaranteeRefusalBackoff();
  /** One funding-bank read per club per poll, shared by every deferred spawn. */
  private fundingBankReads = new Map<string, Promise<number | null>>();
  /** One club row read per club per poll, shared by the bank and the arena check. */
  private clubRowReads = new Map<string, Promise<ScheduleClubRow | null>>();
  /** Schedules found deleted (FK 23503) during the current pass. */
  private retiredScheduleIds = new Set<string>();

  /** The schedule's club row, or null when it could not be read. */
  private readonly readClubRow = (clubId: string): Promise<ScheduleClubRow | null> => {
    const cached = this.clubRowReads.get(clubId);
    if (cached) return cached;
    const read = (async (): Promise<ScheduleClubRow | null> => {
      const { data, error } = await supabase
        .from('clubs')
        .select('id, chip_treasury, union_id, asset, is_platform')
        .eq('id', clubId)
        .maybeSingle();
      if (error || !data) return null;
      return data as ScheduleClubRow;
    })();
    this.clubRowReads.set(clubId, read);
    return read;
  };

  /**
   * The bank that funds this club's overlays: its union's wallet, else its
   * treasury - and for the Diamond Arena, the arena house's spare capacity
   * (fn_ca_diamond_house_available), which is what a Diamond guarantee is
   * earmarked against. Null when it could not be read.
   */
  private readonly readFundingBank = (clubId: string): Promise<number | null> => {
    const cached = this.fundingBankReads.get(clubId);
    if (cached) return cached;
    const read = (async (): Promise<number | null> => {
      const club = await this.readClubRow(clubId);
      if (!club) return null;
      if (isDiamondArenaClubRow(club)) {
        const { data: available, error: houseErr } = await supabase.rpc(
          DIAMOND_HOUSE_AVAILABLE_RPC
        );
        if (houseErr) return null;
        const n = Number(available);
        return Number.isFinite(n) ? n : null;
      }
      if (!club.union_id) return Number(club.chip_treasury ?? 0);
      const { data: wallet, error: walletErr } = await supabase
        .from('union_wallets')
        .select('chip_balance')
        .eq('union_id', club.union_id)
        .maybeSingle();
      if (walletErr) return null;
      return Number(wallet?.chip_balance ?? 0);
    })();
    this.fundingBankReads.set(clubId, read);
    return read;
  };

  private lifecycleIsCurrent(generation: number): boolean {
    return this.isRunning && this.lifecycleGeneration === generation;
  }

  private trackLifecycleJob<T>(job: Promise<T>): Promise<T> {
    const tracked = job.finally(() => this.lifecycleJobs.delete(tracked));
    this.lifecycleJobs.add(tracked);
    return tracked;
  }

  private launchPoll(generation: number): void {
    if (!this.lifecycleIsCurrent(generation)) return;
    void this.trackLifecycleJob(this.poll(generation)).catch((error) =>
      reportError(error, 'ScheduledTournaments.detached_poll_failed')
    );
  }

  private async drainLifecycleJobs(): Promise<void> {
    while (this.lifecycleJobs.size > 0) {
      await Promise.allSettled([...this.lifecycleJobs]);
    }
  }

  start(): void {
    if (this.stopOperation) {
      console.warn('[ScheduledTournaments] Start refused while the prior generation is stopping');
      return;
    }
    if (this.isRunning) {
      console.log('[ScheduledTournaments] Already running');
      return;
    }
    this.isRunning = true;
    const generation = ++this.lifecycleGeneration;
    console.log('[ScheduledTournaments] Service started - polling every 60s');
    // THE FREEZE (Dan 2026-09-01): starting a scheduled event registers and
    // seats its field. An event whose start time falls inside the break
    // starts on the first poll after the thaw, up to a minute late - which is
    // also exactly when its players are back at the felt to see it.
    this.pollTimer = setInterval(() => {
      if (isMaintenanceFrozen()) return;
      this.launchPoll(generation);
    }, POLL_INTERVAL_MS);
    this.launchPoll(generation);
  }

  stop(): Promise<void> {
    if (this.stopOperation) return this.stopOperation;

    // Synchronous ownership fence: no new poll can be admitted after here.
    this.isRunning = false;
    this.lifecycleGeneration++;
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = null;

    const drain = (async () => {
      await this.drainLifecycleJobs();
      console.log('[ScheduledTournaments] Stopped');
    })();
    const trackedStop = drain.finally(() => {
      if (this.stopOperation === trackedStop) this.stopOperation = null;
    });
    this.stopOperation = trackedStop;
    return trackedStop;
  }

  // ─────────────────────────────────────────────────────────────────────────
  // POLL
  // ─────────────────────────────────────────────────────────────────────────

  private async poll(generation: number): Promise<void> {
    // THE FREEZE IS TOTAL (Dan 2026-09-03): start() polls once immediately; gate
    // the poll itself, not only the interval that schedules it.
    if (!this.lifecycleIsCurrent(generation) || isMaintenanceFrozen()) return;
    if (this.polling) return;
    this.polling = true;
    this.clubRowReads = new Map();
    this.fundingBankReads = new Map();
    this.retiredScheduleIds = new Set();
    try {
      // THE FIXED BOARD IS HARD CODED (config/fixedBoard.ts). Written by this
      // binary before it reads a schedule, so the board it runs is the board
      // it was built with. Until the write lands, it is retried every poll;
      // after that it is re-asserted every FIXED_BOARD_RESYNC_MS.
      if (Date.now() - this.fixedBoardSyncedAt >= FIXED_BOARD_RESYNC_MS) {
        try {
          if (await this.syncFixedBoard()) this.fixedBoardSyncedAt = Date.now();
        } catch (err: unknown) {
          // A failed write never costs the rest of the poll its schedules.
          reportError(
            new Error(
              `[ScheduledTournaments] fixed board sync failed: ${(err as Error)?.message ?? err}`
            ),
            'ScheduledTournaments.fixed_board_sync_failed'
          );
        }
        if (!this.lifecycleIsCurrent(generation)) return;
      }
      const { data: schedules, error } = await supabase
        .from('tournament_schedules')
        .select('*')
        .eq('active', true);
      if (!this.lifecycleIsCurrent(generation)) return;
      if (error) {
        reportError(
          new Error(`[ScheduledTournaments] schedule read failed: ${error.message}`),
          'ScheduledTournaments.schedule_read_failed'
        );
      } else {
        for (const schedule of (schedules ?? []) as TournamentScheduleRow[]) {
          if (!this.lifecycleIsCurrent(generation)) return;
          // A failed schedule NEVER breaks the loop for its neighbours.
          try {
            await this.processSchedule(schedule);
            if (!this.lifecycleIsCurrent(generation)) return;
          } catch (err: unknown) {
            reportError(
              new Error(
                `[ScheduledTournaments] schedule ${String(schedule?.id).slice(0, 8)} failed: ${(err as Error)?.message ?? err}`
              ),
              'ScheduledTournaments.schedule_failed'
            );
          }
        }
      }

      // A STUCK SPAWN CLAIM REPAIRS ITSELF (owner 2026-11-05,
      // orphanSpawnClaims.ts): a claim a dead spawn left with no tournament
      // is linked or released, so the occurrence is never silently skipped.
      if (Date.now() - this.orphanClaimsSweptAt >= ORPHAN_SPAWN_SWEEP_MS) {
        this.orphanClaimsSweptAt = Date.now();
        try {
          await sweepOrphanSpawnClaims(supabase, new Date(), reportError, this.orphanClaimsSeen);
        } catch (err: unknown) {
          reportError(
            new Error(
              `[ScheduledTournaments] orphan spawn claim sweep failed: ${(err as Error)?.message ?? err}`
            ),
            'ScheduledTournaments.orphan_claim_sweep_failed'
          );
        }
        if (!this.lifecycleIsCurrent(generation)) return;
      }

      try {
        if (!this.lifecycleIsCurrent(generation)) return;
        await this.processRestartEvery();
        if (!this.lifecycleIsCurrent(generation)) return;
      } catch (err: unknown) {
        reportError(
          new Error(
            `[ScheduledTournaments] restart-every sweep failed: ${(err as Error)?.message ?? err}`
          ),
          'ScheduledTournaments.restart_sweep_failed'
        );
      }
    } catch (err: unknown) {
      reportError(
        new Error(`[ScheduledTournaments] poll failed: ${(err as Error)?.message ?? err}`),
        'ScheduledTournaments.poll_failed'
      );
    } finally {
      this.polling = false;
    }
  }

  /**
   * Make tournament_schedules hold exactly the hard-coded board in
   * config/fixedBoard.ts (planFixedBoardSync). True when the table matches,
   * false when a read or write failed (retried on the next poll).
   */
  private async syncFixedBoard(): Promise<boolean> {
    const { data, error } = await supabase
      .from('tournament_schedules')
      .select('id, club_id, active, days_of_week, start_times_utc, time_zone, config')
      .not('config->>fixedBoard', 'is', null);
    if (error) {
      reportError(
        new Error(`[ScheduledTournaments] fixed board read failed: ${error.message}`),
        'ScheduledTournaments.fixed_board_read_failed'
      );
      return false;
    }
    // A CLOSED ARENA IS NOT ON THE BOARD (2026-11-18, planFixedBoardSync).
    // Unread closures are not "no closures": the write waits for the next poll.
    const { data: closures, error: closureError } = await supabase
      .from('ca_diamond_arena_owner_closure')
      .select('club_id')
      .eq('closed', true);
    if (closureError) {
      reportError(
        new Error(`[ScheduledTournaments] arena closure read failed: ${closureError.message}`),
        'ScheduledTournaments.fixed_board_closure_read_failed'
      );
      return false;
    }
    const closedClubIds = new Set(
      ((closures ?? []) as { club_id: string }[]).map((c) => c.club_id)
    );
    const plan = planFixedBoardSync(
      (data ?? []) as ExistingFixedBoardRow[],
      undefined,
      undefined,
      closedClubIds
    );
    let ok = true;
    for (const id of plan.deactivate) {
      const { error: e } = await supabase
        .from('tournament_schedules')
        .update({ active: false })
        .eq('id', id);
      if (e) ok = false;
    }
    for (const { id, row } of plan.updates) {
      const { error: e } = await supabase.from('tournament_schedules').update(row).eq('id', id);
      if (e) ok = false;
    }
    if (plan.inserts.length > 0) {
      const { error: e } = await supabase.from('tournament_schedules').insert(plan.inserts);
      if (e) ok = false;
    }
    if (!ok) {
      reportError(
        new Error('[ScheduledTournaments] fixed board write failed - retried next poll'),
        'ScheduledTournaments.fixed_board_write_failed'
      );
      return false;
    }
    const changed = plan.inserts.length + plan.updates.length + plan.deactivate.length;
    if (changed > 0) {
      console.log(
        `[ScheduledTournaments] Fixed board written: ${plan.inserts.length} added, ` +
          `${plan.updates.length} updated, ${plan.deactivate.length} retired`
      );
    }
    return true;
  }

  private async processSchedule(schedule: TournamentScheduleRow): Promise<void> {
    const cfg = this.parseConfig(schedule);
    if (!cfg) return; // unparseable config — reported inside, fail closed

    const hasTimes = (schedule.start_times_utc ?? []).length > 0;
    if (hasTimes) {
      await this.processTimedSchedule(schedule, cfg);
    } else if (schedule.interval_minutes && schedule.interval_minutes > 0) {
      await this.processIntervalSchedule(schedule, cfg);
    }
    // Neither times nor interval: nothing to do (fn_upsert refuses this shape,
    // but a hand-written row must not crash the loop).
  }

  // ─────────────────────────────────────────────────────────────────────────
  // TIMED MODE
  // ─────────────────────────────────────────────────────────────────────────

  private async processTimedSchedule(
    schedule: TournamentScheduleRow,
    cfg: Record<string, unknown>
  ): Promise<void> {
    // Optional per-schedule look-ahead (minutes, 30 min .. 7 days), else the
    // buy-in decides: 48 hours, or 6 days above 200. See spawnAheadMsFor.
    const cadence = String(cfg.recurrenceCadence ?? 'weekly').toLowerCase();
    const monthlyDay = Math.min(31, Math.max(1, Number(cfg.recurrenceDayOfMonth) || 1));
    // The day of month is read on the schedule's own calendar (UTC for a
    // NULL zone, so unchanged there).
    const now = new Date();
    const aheadMs = spawnAheadMsFor(cfg);
    const onCadence = (spawn: SpawnDue) =>
      cadence === 'monthly' ? Number(spawn.localDate.slice(8, 10)) === monthlyDay : true;
    const dueNew = timedSpawnsDue(schedule, now, aheadMs).filter(onCadence);

    /* A SCHEDULE'S TIMES CAN MOVE WITHOUT A DAY OF DOUBLES (2026-10-16).
       Occurrences are spawned up to days ahead, keyed on their start time. A
       row whose times change would otherwise spawn the NEW times beside the
       old occurrences already on the board for every date in the
       look-ahead. A row carrying a time change keeps each date on the old
       times when it is before the change or already has an old-time
       occurrence, and moves a date only when nothing of it exists yet. */
    const change = scheduleTimeChange(cfg, schedule.start_times_utc ?? []);
    const duePrev = change
      ? timedSpawnsDue({ ...schedule, start_times_utc: change.previous }, now, aheadMs).filter(
          onCadence
        )
      : [];
    const prevDayKeys = change ? previousDayKeys(schedule.id, change, [...dueNew, ...duePrev]) : [];
    const candidates = [...dueNew, ...duePrev];
    if (candidates.length === 0) return;

    // 2026-08-31: pre-filter instances whose spawn key is already claimed.
    // The INSERT + UNIQUE(spawn_key) in claimSpawn remains the atomic claim —
    // this read is purely a courtesy check. Without it, every poll (60s)
    // re-INSERTed every already-claimed instance inside the multi-day
    // look-ahead and ate a 23505 for each: a permanent ~2/sec duplicate-key
    // error storm in the Postgres logs that buried real unique violations and
    // wasted a doomed write per schedule instance per minute. A claim that
    // lands between this read and the INSERT still gets its 23505 and stands
    // down exactly as before; if the read itself fails, fall back to
    // attempting everything (the old behaviour), never to skipping spawns.
    let claimedSet: Set<string> | null = null;
    const { data: claimedRows, error: claimedErr } = await supabase
      .from('tournament_schedule_spawns')
      .select('spawn_key')
      .in('spawn_key', [...new Set([...candidates.map((d) => d.spawnKey), ...prevDayKeys])]);
    if (!claimedErr && Array.isArray(claimedRows)) {
      claimedSet = new Set(claimedRows.map((r: { spawn_key: string }) => r.spawn_key));
    }
    // A time change cannot be resolved without knowing what exists: an
    // unreadable answer waits for the next poll rather than guess and double.
    if (change && !claimedSet) return;

    /* A PRE-SPAWNED OCCURRENCE FOLLOWS ITS SCHEDULE (2026-10-17). Before the
       dates are resolved onto old or new times, the occurrences already on
       the board are moved to where their schedule now says they belong:
       start_time first, spawn key second, so a failure between the two
       leaves the date reading "old times claimed" and nothing can double. A
       date whose conform completed no longer holds an old-time claim, so
       resolveTimeChange puts it on the new times in this same poll. */
    if (change && claimedSet) {
      const plans = planOccurrenceConform(
        schedule,
        change,
        claimedSet,
        candidates.map((d) => d.localDate),
        now
      );
      await this.conformClaimedOccurrences(schedule, plans, claimedSet);
    }
    /* A BUILT EVENT MATCHES ITS SCHEDULE (owner 2026-11-05). A claimed
       Midway Free Buy occurrence built in a format its schedule no longer
       names is rebuilt, while it is unstarted and horse-only, before this
       pass decides what to spawn: the database cancels it (every entry
       refunded) and releases its claim in one transaction, so the loop below
       spawns the date fresh from the schedule. */
    if (claimedSet) {
      await this.rebuildWrongShapedMidwayOccurrences(
        schedule,
        cfg,
        candidates.map((d) => d.spawnKey).filter((k) => claimedSet!.has(k)),
        claimedSet
      );
    }
    const due = change
      ? resolveTimeChange(dueNew, duePrev, change, claimedSet!, schedule.id)
      : dueNew;

    for (const spawn of due) {
      if (this.retiredScheduleIds.has(schedule.id)) return; // deleted mid-pass
      if (claimedSet?.has(spawn.spawnKey)) continue; // already spawned
      await this.spawnInstance(schedule, cfg, spawn.spawnKey, spawn.startTime);
    }
  }

  /** A refused rebuild (a human registered, too close to start) is a
   * stable answer: ask the database again at most this often per event. */
  private static readonly MIDWAY_REBUILD_RETRY_MS = 10 * 60_000;
  private readonly midwayRebuildAskedAt = new Map<string, number>();

  /**
   * A BUILT EVENT MATCHES ITS SCHEDULE (owner 2026-11-05): the row work behind
   * shouldRebuildMidwayOccurrence. For each claimed occurrence of a Midway
   * Free Buy schedule whose built format is not the one the schedule names,
   * fn_ca_rebuild_midway_free_buy_to_its_schedule re-checks everything under
   * the event's lock and, only for an unstarted horse-only field, cancels it
   * through atomic_cancel_tournament (every horse refunded exactly as a human
   * would be) and releases its spawn claim in the same transaction. The key
   * then leaves claimedSet, so this same pass spawns the date in the
   * schedule's shape and the pre-start ramp registers the field again. Every
   * failure skips that occurrence, never the loop. Not a sweep: it runs only
   * inside this schedule's own sync pass, on dates the pass is already
   * resolving.
   */
  private async rebuildWrongShapedMidwayOccurrences(
    schedule: TournamentScheduleRow,
    cfg: Record<string, unknown>,
    claimedKeys: string[],
    claimedSet: Set<string>
  ): Promise<void> {
    if (!cfg.midwayFreeBuyFormat || claimedKeys.length === 0 || isMaintenanceFrozen()) return;
    try {
      const { data: spawns, error: spawnErr } = await supabase
        .from('tournament_schedule_spawns')
        .select('spawn_key, tournament_id')
        .in('spawn_key', claimedKeys);
      if (spawnErr || !Array.isArray(spawns)) return; // fail closed
      const keyOf = new Map<string, string>();
      for (const s of spawns as Array<{ spawn_key: string; tournament_id: string | null }>) {
        if (s.tournament_id) keyOf.set(s.tournament_id, s.spawn_key);
      }
      if (keyOf.size === 0) return;
      const { data: rows, error: rowErr } = await supabase
        .from('tournaments')
        .select(
          'id, name, status, start_time, started_at, prize_pool_finalized, is_pko, is_bounty, ' +
            'is_mystery_bounty, all_in_or_fold, bounty_amount, guaranteed_prize'
        )
        .in('id', [...keyOf.keys()]);
      if (rowErr || !Array.isArray(rows)) return; // fail closed
      const nowMs = Date.now();
      for (const row of rows as unknown as Array<
        MidwayOccurrenceUnderReview & { id: string; name?: string }
      >) {
        if (!shouldRebuildMidwayOccurrence(cfg, row, nowMs)) continue;
        const askedAt = this.midwayRebuildAskedAt.get(row.id) ?? 0;
        if (nowMs - askedAt < ScheduledTournamentService.MIDWAY_REBUILD_RETRY_MS) continue;
        this.midwayRebuildAskedAt.set(row.id, nowMs);
        if (isMaintenanceFrozen()) return;
        const { data: out, error } = await supabase.rpc(
          'fn_ca_rebuild_midway_free_buy_to_its_schedule',
          { p_tournament_id: row.id }
        );
        if (error) {
          reportError(
            new Error(
              `[ScheduledTournaments] "${String(row.name ?? schedule.name)}" (${row.id.slice(0, 8)}) could not be rebuilt to its schedule: ${error.message}`
            ),
            'ScheduledTournaments.midway_rebuild_failed'
          );
          continue;
        }
        const result = (out ?? {}) as {
          rebuilt?: boolean;
          reason?: string;
          format?: string;
          expected_format?: string;
          entries_refunded?: number;
        };
        if (result.rebuilt !== true) {
          console.log(
            `[ScheduledTournaments] "${String(row.name ?? schedule.name)}" (${row.id.slice(0, 8)}) left as built: ${result.reason ?? 'unknown'}`
          );
          continue;
        }
        this.midwayRebuildAskedAt.delete(row.id);
        const key = keyOf.get(row.id);
        if (key) claimedSet.delete(key);
        console.log(
          `[ScheduledTournaments] "${String(row.name ?? schedule.name)}" (${row.id.slice(0, 8)}) was ${result.format ?? 'unformatted'}, ` +
            `its schedule names ${result.expected_format}: cancelled with ${result.entries_refunded ?? 0} entr(ies) refunded and rebuilt from the schedule`
        );
      }
    } catch (e) {
      reportError(
        e instanceof Error ? e : new Error(String(e)),
        'ScheduledTournaments.midway_rebuild_failed'
      );
    }
  }

  /**
   * A PRE-SPAWNED OCCURRENCE FOLLOWS ITS SCHEDULE (2026-10-17): the row work
   * behind planOccurrenceConform. For each planned move, the occurrence is
   * read and must still qualify — ANNOUNCED/REGISTERING, pool not finalized,
   * pre-start by CONFORM_MIN_LEAD_MS — then its start_time moves to the new
   * slot (guarded by the start_time it was read at, so a board that moved
   * underneath waits for the next poll) and ONLY THEN its spawn key is
   * renamed. The order is the safety: a crash between the two leaves the
   * date reading "old time claimed", which resolveTimeChange keeps on the old
   * times, so nothing ever doubles; the rename is retried next poll because
   * the old key still names a conformed-but-unrenamed occurrence
   * (alreadyMoved below). The guarantee is never touched: it is the frozen
   * settlement contract. Every failure skips THAT occurrence and never the
   * loop; a skipped conform is retried on the next poll.
   */
  private async conformClaimedOccurrences(
    schedule: TournamentScheduleRow,
    plans: OccurrenceConformPlan[],
    claimedSet: Set<string>
  ): Promise<void> {
    if (plans.length === 0 || isMaintenanceFrozen()) return;
    const nowMs = Date.now();
    for (const plan of plans.slice(0, OCCURRENCE_CONFORM_MAX_PER_POLL)) {
      try {
        const { data: spawnRow, error: spawnErr } = await supabase
          .from('tournament_schedule_spawns')
          .select('spawn_key, tournament_id')
          .eq('spawn_key', plan.oldKey)
          .maybeSingle();
        if (spawnErr || !spawnRow?.tournament_id) continue; // fail closed
        const { data: t, error: tErr } = await supabase
          .from('tournaments')
          .select('id, status, start_time, prize_pool_finalized')
          .eq('id', spawnRow.tournament_id)
          .maybeSingle();
        if (tErr || !t) continue;
        const startMs = Date.parse(String(t.start_time));
        const alreadyMoved = startMs === plan.newStart.getTime();
        if (!alreadyMoved) {
          const movable =
            ['ANNOUNCED', 'REGISTERING'].includes(String(t.status)) &&
            t.prize_pool_finalized !== true &&
            startMs - nowMs > CONFORM_MIN_LEAD_MS;
          if (!movable) continue;
          const { data: moved, error: moveErr } = await supabase
            .from('tournaments')
            .update({
              start_time: plan.newStart.toISOString(),
              updated_at: new Date().toISOString(),
            })
            .eq('id', t.id)
            .eq('start_time', t.start_time)
            .in('status', ['ANNOUNCED', 'REGISTERING'])
            .is('prize_pool_finalized', t.prize_pool_finalized ?? null)
            .select('id, start_time')
            .maybeSingle();
          if (moveErr) {
            reportError(
              new Error(
                `[ScheduledTournaments] occurrence conform could not move ${plan.oldKey}: ${moveErr.message}`
              ),
              'ScheduledTournaments.occurrence_conform_move_failed'
            );
            continue;
          }
          // A successful HTTP response can still mean the compare-and-set lost.
          if (
            !moved ||
            moved.id !== t.id ||
            Date.parse(String(moved.start_time)) !== plan.newStart.getTime()
          )
            continue;
        }
        // The key follows the event it spent — strictly after the move.
        const { data: renamed, error: renameErr } = await supabase
          .from('tournament_schedule_spawns')
          .update({ spawn_key: plan.newKey })
          .eq('spawn_key', plan.oldKey)
          .eq('tournament_id', t.id)
          .select('spawn_key, tournament_id')
          .maybeSingle();
        if (renameErr) {
          reportError(
            new Error(
              `[ScheduledTournaments] occurrence conform could not rename ${plan.oldKey}: ${renameErr.message}`
            ),
            'ScheduledTournaments.occurrence_conform_rename_failed'
          );
          continue;
        }
        if (!renamed || renamed.spawn_key !== plan.newKey || renamed.tournament_id !== t.id)
          continue;
        claimedSet.delete(plan.oldKey);
        claimedSet.add(plan.newKey);
        console.log(
          `[ScheduledTournaments] "${schedule.name}" occurrence followed its schedule: ` +
            `${plan.oldKey} -> ${plan.newKey} (start ${plan.newStart.toISOString()})`
        );
      } catch (e) {
        reportError(
          e instanceof Error ? e : new Error(String(e)),
          'ScheduledTournaments.occurrence_conform_failed'
        );
      }
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // INTERVAL MODE
  // ─────────────────────────────────────────────────────────────────────────

  private async processIntervalSchedule(
    schedule: TournamentScheduleRow,
    cfg: Record<string, unknown>
  ): Promise<void> {
    const { count: liveCount, error: liveErr } = await supabase
      .from('tournaments')
      .select('id', { count: 'exact', head: true })
      .eq('schedule_id', schedule.id)
      .in('status', LIVE_STATUSES);
    if (liveErr || liveCount === null || liveCount === undefined) return; // fail closed

    const { data: prev, error: prevErr } = await supabase
      .from('tournaments')
      .select('id, status, ended_at, created_at')
      .eq('schedule_id', schedule.id)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (prevErr) return; // fail closed

    // A terminal instance with no ended_at stamp is treated as ended at its
    // creation time — better a late respawn than a schedule stuck forever.
    const terminal = prev && !LIVE_STATUSES.includes(String(prev.status)) ? prev : null;
    const lastEndedAt = prev?.ended_at
      ? new Date(prev.ended_at)
      : terminal?.created_at
        ? new Date(terminal.created_at)
        : null;

    const now = new Date();
    const dueNow = intervalRespawnDue({
      hasLive: liveCount > 0,
      everSpawned: !!prev,
      lastEndedAt,
      intervalMinutes: schedule.interval_minutes as number,
      now,
    });
    if (!dueNow) return;

    const startTime = new Date(now.getTime() + 5 * 60 * 1000);
    await this.spawnInstance(
      schedule,
      cfg,
      intervalSpawnKey(schedule.id, now),
      startTime,
      // the interval key changes every minute; its refusal is the schedule's
      `${schedule.id}:interval`
    );
  }

  // ─────────────────────────────────────────────────────────────────────────
  // SPAWN — claim key, insert tournament, record id, seed horses
  // ─────────────────────────────────────────────────────────────────────────

  private async spawnInstance(
    schedule: TournamentScheduleRow,
    cfg: Record<string, unknown>,
    spawnKey: string,
    startTime: Date,
    deferralKey: string = spawnKey
  ): Promise<void> {
    // THE DAILY WINDOW (owner 2026-11-03): no scheduled event starts outside
    // 6:00 AM to 11:00 PM Chicago. The schedule writer already refuses such a
    // fixed time; this also bounds interval schedules (which respawn five
    // minutes after the last instance ends, at any hour) and any hand-written
    // row. Nothing is claimed, so the occurrence is simply not published.
    // The one carve-out (owner 2026-11-04): the Midway Union's 12:30 AM
    // Midnight Free Buy (dailyWindowCarveOut).
    const carvedOut = dailyWindowCarveOut(
      {
        clubId: schedule.club_id,
        unionId: schedule.union_id,
        name: typeof cfg.fixedBoard === 'string' ? cfg.fixedBoard : schedule.name,
      },
      startTime
    );
    if (!carvedOut) {
      if (!tournamentStartAllowed(startTime)) return;
    }
    // A spawn the bank refused is asked again only when the answer can have
    // changed (guaranteeRefusalBackoff.ts), not on every 60-second poll.
    if (!(await this.guaranteeBackoff.shouldAttempt(deferralKey, this.readFundingBank))) return;

    // Resolve everything that can fail BEFORE claiming the spawn key, so a
    // skipped spawn (e.g. satellite target not found yet) is retried next poll
    // instead of being burned forever.
    // Dan 2026-10-21: every MTT and satellite runs one locked clock per level.
    const built = await this.buildInsertRow(schedule, cfg, startTime);
    // Dan 2026-10-21: no bounty, PKO or mystery bounty MTT is a freezeout;
    // each rebuys until registration closes (bountyRebuyPolicy.ts).
    // Dan 2026-10-22: a mystery bounty seals its whole bounty pool into chests
    // opened at the money and splits its entry 50/50 (mysteryBountyTerms.ts).
    // The row is in chips here; the Diamond door scales it to whole Diamonds.
    const row = built
      ? withReducedTournamentGuarantee(
          withMysteryBountyTerms(
            withBountyRebuyUntilRegistrationCloses(withLockedLevelClock(built))
          )
        )
      : built;
    if (!row) {
      // A satellite whose target event does not exist yet is not a missed
      // event: a daily satellite feeding a weekly target only runs once that
      // target is on the board, by design. Everything else that refuses the
      // row is a configuration the schedule can never spawn.
      if (this.waitingForSatelliteTarget.delete(occurrenceKey(schedule.id, startTime))) return;
      await this.pageMissedOccurrence(
        schedule,
        startTime,
        this.takeRefusalReason(schedule.id, startTime) ??
          'its configuration was refused before creation (the ScheduledTournaments error log names the rule)'
      );
      return;
    }

    /* THE DIAMOND ARENA RUNS THE MIDWAY UNION'S SCHEDULE (Dan 2026-10-06:
       "USE THE SAME TOURNAMENT SCHEDULE AND RAKE AS THE MIDWAY UNION FOR
       NOW"). A schedule hung off the arena is built into the same row as
       every other schedule - one set of presets, satellite rules and checks -
       and then created through the arena's own door instead of a direct
       insert, because only that door prices the entry in whole Diamonds and
       earmarks the guarantee on the arena house. See diamondScheduledSpawn.ts.
       Unknown is not chips: a club row that cannot be read skips this poll. */
    const arena = await this.scheduleIsDiamondArena(schedule);
    if (arena === null) return;
    let diamondConfig: Record<string, unknown> | null = null;
    if (arena) {
      const mapped = diamondSpawnConfig(
        row,
        row.satellite_target_id
          ? { ...cfg, buyIn: Number(row.buy_in_amount) + Number(row.buy_in_fee) }
          : cfg,
        startTime
      );
      if (!mapped.ok) {
        reportError(
          new Error(
            `[ScheduledTournaments] schedule ${schedule.id.slice(0, 8)} cannot be priced in whole Diamonds: ${mapped.reason} - skipping`
          ),
          'ScheduledTournaments.diamond_config_refused'
        );
        await this.pageMissedOccurrence(schedule, startTime, mapped.reason);
        return;
      }
      diamondConfig = mapped.config;
    }

    if (!(await this.claimSpawn(schedule.id, spawnKey))) return; // already spawned

    if (diamondConfig) {
      const diamondId = await this.spawnDiamondInstance(
        schedule,
        spawnKey,
        startTime,
        diamondConfig,
        deferralKey
      );
      if (!diamondId) return;
      await this.clearMissedOccurrencePage(schedule.id);
      await this.finishSpawn(row, cfg, spawnKey, startTime, diamondId);
      return;
    }

    const { data: created, error: insertErr } = await supabase
      .from('tournaments')
      .insert(row)
      .select('id')
      .maybeSingle();

    if (insertErr || !created) {
      const msg = insertErr?.message ?? 'unknown';
      if (insertErr?.code === '23505' || /duplicate key|unique constraint/i.test(msg)) {
        // uq_scheduled_tournament_one_live_per_name: a same-named pre-start
        // event already exists. Benign — the event the schedule wanted is on
        // the board.
        //
        // RELEASE THE CLAIM ANYWAY (2026-08-23). Holding it was right at a
        // 30-minute look-ahead, where a collision meant "this same instance
        // is already there". At a 24-hour look-ahead it means something
        // different: a schedule with two start times (Hot Turbo runs 15:00
        // AND 21:00) has both instances due in the same poll, and the later
        // one collides with the earlier one that is still pre-start. Holding
        // the key would burn the 21:00 game for the day. Releasing lets it be
        // retried each poll and spawn the moment the earlier instance starts.
        this.guaranteeBackoff.settled(deferralKey);
        console.log(
          `[ScheduledTournaments] "${row.name}" already live pre-start - spawn ${spawnKey} deferred`
        );
        await supabase
          .from('tournament_schedule_spawns')
          .delete()
          .eq('spawn_key', spawnKey)
          .is('tournament_id', null);
        return;
      }
      // RELEASE THE CLAIM (2026-08-23). The key is claimed before the
      // insert so two spawners cannot race — but on a FAILED insert it was
      // left claimed, which permanently burns that instance: the next poll
      // sees the key, stands down, and the event simply never happens. Two
      // orphan rows (tournament_id NULL) were sitting in prod from exactly
      // this, one of them the Saturday Speedway 21:30. Deleting the claim
      // hands the slot back to the next poll; if the delete itself fails the
      // old burn-forever behaviour is what remains, which is no worse.
      const { error: releaseErr } = await supabase
        .from('tournament_schedule_spawns')
        .delete()
        .eq('spawn_key', spawnKey)
        .is('tournament_id', null);
      if (releaseErr) {
        reportError(
          new Error(
            `[ScheduledTournaments] could not release burnt spawn key ${spawnKey}: ${releaseErr.message}`
          ),
          'ScheduledTournaments.spawn_release_failed'
        );
      }
      reportError(
        new Error(`[ScheduledTournaments] insert failed for ${spawnKey}: ${msg}`),
        'ScheduledTournaments.insert_failed'
      );
      await this.pageMissedOccurrence(schedule, startTime, msg);
      // THE POP-UP (Dan 2026-08-29): "IF THE BANK DOESN'T HOLD ENOUGH CHIPS A
      // POP UP MUST APPEAR LETTING THE CLUB OR UNION KNOW THEY NEED MORE CHIPS
      // IN THE BANK TO COVER THE GUARANTEE."
      //
      // The guard is a BEFORE INSERT trigger, and a trigger that raises rolls
      // back everything it wrote itself — so the refusal CANNOT write its own
      // notification. This is the other half: on the guard's signature
      // ('cannot guarantee', errcode 55000), write the durable owner-facing
      // notification from a fresh transaction. fn_notify_guarantee_bank_short
      // dedupes on unread per recipient per bank, so a schedule that re-fails
      // every 30s poll produces ONE standing bell notification, not a storm.
      if (isGuaranteeBankRefusal(msg) && row.club_id) {
        await this.guaranteeBackoff.refused(
          deferralKey,
          String(row.club_id),
          msg,
          this.readFundingBank
        );
        const { error: notifyErr } = await supabase.rpc('fn_notify_guarantee_bank_short', {
          p_club_id: row.club_id,
        });
        if (notifyErr) {
          reportError(
            new Error(
              `[ScheduledTournaments] guarantee refusal could not notify the owners: ${notifyErr.message}`
            ),
            'ScheduledTournaments.guarantee_notify_failed'
          );
        }
      } else {
        this.guaranteeBackoff.settled(deferralKey);
      }
      return;
    }
    this.guaranteeBackoff.settled(deferralKey);
    await this.clearMissedOccurrencePage(schedule.id);
    await this.finishSpawn(row, cfg, spawnKey, startTime, created.id);
  }

  /**
   * Is this schedule hung off the Diamond Arena? A union schedule never is (a
   * Diamond game cannot belong to a union), so it is answered without a read.
   * Otherwise the club row decides, through the shared arena contract. Null
   * when the club row could not be read - not an answer, so the spawn waits.
   */
  private async scheduleIsDiamondArena(schedule: TournamentScheduleRow): Promise<boolean | null> {
    if (schedule.union_id) return false;
    const club = await this.readClubRow(schedule.club_id);
    if (!club) {
      reportError(
        new Error(
          `[ScheduledTournaments] schedule ${schedule.id.slice(0, 8)}: club row unreadable - spawn waits for the next poll`
        ),
        'ScheduledTournaments.club_read_failed'
      );
      return null;
    }
    return isDiamondArenaClubRow(club);
  }

  /**
   * Create one Diamond Arena occurrence through its door. Returns the
   * tournament id, or null when the door refused or could not be asked.
   *
   * FAILS CLOSED. A refusal (or an unreadable answer) is reported with the
   * door's own reason, the claim is released so the occurrence is not burnt,
   * and nothing is linked or seeded - no spawn is ever recorded that the
   * database did not make. The door is idempotent per (schedule, start), so a
   * call that committed but whose answer was lost is answered with the same
   * tournament id on the next attempt. The retry waits on the same backoff a
   * refused chip guarantee does: until the arena house grew by the shortfall
   * the door named, or 5 (doubling to 30) minutes passed.
   */
  private async spawnDiamondInstance(
    schedule: TournamentScheduleRow,
    spawnKey: string,
    startTime: Date,
    config: Record<string, unknown>,
    deferralKey: string
  ): Promise<string | null> {
    let answer: ReturnType<typeof readDiamondSpawnAnswer>;
    try {
      const { data, error } = await supabase.rpc(DIAMOND_SPAWN_RPC, {
        p_schedule_id: schedule.id,
        p_scheduled_start: startTime.toISOString(),
        p_config: config,
      });
      answer = readDiamondSpawnAnswer(data, error);
    } catch (err: unknown) {
      answer = { ok: false, reason: `rpc_threw: ${(err as Error)?.message ?? err}` };
    }
    if (answer.ok) {
      this.guaranteeBackoff.settled(deferralKey);
      if (answer.replayed) {
        console.log(
          `[ScheduledTournaments] Diamond spawn ${spawnKey} already existed - linked to ${answer.tournamentId}`
        );
      }
      return answer.tournamentId;
    }

    const { error: releaseErr } = await supabase
      .from('tournament_schedule_spawns')
      .delete()
      .eq('spawn_key', spawnKey)
      .is('tournament_id', null);
    if (releaseErr) {
      reportError(
        new Error(
          `[ScheduledTournaments] could not release refused Diamond spawn key ${spawnKey}: ${releaseErr.message}`
        ),
        'ScheduledTournaments.spawn_release_failed'
      );
    }
    reportError(
      new Error(`[ScheduledTournaments] Diamond spawn refused for ${spawnKey}: ${answer.reason}`),
      'ScheduledTournaments.diamond_spawn_refused'
    );
    await this.pageMissedOccurrence(schedule, startTime, answer.reason);
    await this.guaranteeBackoff.refused(
      deferralKey,
      schedule.club_id,
      answer.reason,
      this.readFundingBank
    );
    return null;
  }

  /** Link the spawn key to the event it created, and seed horses at the gun. */
  /**
   * A SCHEDULED EVENT THAT WILL NOT EXIST IS PAGED (2026-10-09).
   *
   * Every refusal on the spawn path was an error-log line and nothing else.
   * Four Diamond Arena "$100 Freeroll" schedules were refused by the arena's
   * door on every poll since they were seeded on 2026-10-07 and not one of
   * their occurrences ever existed, with no durable record anywhere. The look
   * ahead is a day or more, so a refusal far from the start is still normal
   * retry traffic; once the start is within MISSED_OCCURRENCE_PAGE_WITHIN_MS
   * and the occurrence still could not be created, players will not get the
   * event, and that is one open alert per schedule (keyed on it) naming the
   * reason. The schedule's next successful spawn closes it.
   */
  private async pageMissedOccurrence(
    schedule: TournamentScheduleRow,
    startTime: Date,
    reason: string
  ): Promise<void> {
    if (!missedOccurrenceIsPageable(startTime, new Date())) return;
    // raiseFinancialAlert never throws; the page can never cost the retry.
    await raiseFinancialAlert(
      'warning',
      MISSED_OCCURRENCE_SOURCE,
      `Scheduled tournament "${schedule.name}" (${schedule.id.slice(0, 8)}) could not be created ` +
        `for ${startTime.toISOString()}: ${reason}`,
      {
        schedule_id: schedule.id,
        club_id: schedule.club_id,
        start_time: startTime.toISOString(),
        reason,
      },
      `scheduled-occurrence-not-created:${schedule.id}`,
      schedule.id
    );
  }

  /**
   * Occurrences buildInsertRow skipped only because no satellite target exists
   * yet. Keyed per occurrence, so concurrent spawns cannot read each other's.
   */
  private readonly waitingForSatelliteTarget = new Set<string>();

  /**
   * The specific reason buildInsertRow refused an occurrence, when it knows
   * one better than the generic "configuration refused" (keyed per
   * occurrence). Read once by spawnInstance's page, then forgotten.
   */
  private readonly refusalReasons = new Map<string, string>();

  /** (schedule, cancelled target) pairs already written to the error log. */
  private readonly reportedCancelledTargets = new Set<string>();

  private takeRefusalReason(scheduleId: string, startTime: Date): string | undefined {
    const key = occurrenceKey(scheduleId, startTime);
    const reason = this.refusalReasons.get(key);
    this.refusalReasons.delete(key);
    return reason;
  }

  /** Housekeeping only: it never throws, so it can never cost a spawn. */
  private async clearMissedOccurrencePage(scheduleId: string): Promise<void> {
    try {
      const at = new Date().toISOString();
      const { error } = await supabase
        .from('financial_alerts')
        .update({
          resolved: true,
          resolved_at: at,
          resolution: `The schedule created its next occurrence at ${at}.`,
        })
        .eq('source', MISSED_OCCURRENCE_SOURCE)
        .eq('context->>schedule_id', scheduleId)
        .or('resolved.is.null,resolved.eq.false');
      if (error) reportError(error, 'ScheduledTournaments.occurrence_page_clear_failed');
    } catch (err) {
      reportError(err, 'ScheduledTournaments.occurrence_page_clear_failed');
    }
  }

  private async finishSpawn(
    row: Record<string, unknown>,
    cfg: Record<string, unknown>,
    spawnKey: string,
    startTime: Date,
    createdId: string
  ): Promise<void> {
    const { error: linkErr } = await supabase
      .from('tournament_schedule_spawns')
      .update({ tournament_id: createdId })
      .eq('spawn_key', spawnKey);
    if (linkErr) {
      // The tournament exists and the key is claimed; a missing back-link is
      // an audit gap, not a correctness problem. Report and continue.
      reportError(
        new Error(`[ScheduledTournaments] spawn link failed for ${spawnKey}: ${linkErr.message}`),
        'ScheduledTournaments.spawn_link_failed'
      );
    }

    // Creation uses the same entry window as discovery and registration:
    // free entries may build hours early; regular entries start an hour out.
    // The registration owner bounds this seed to the event's random curve.
    const minPlayers = Number(row.min_players) || 3;
    const horsesRaw = Number((cfg as Record<string, unknown>).horsesToRegister);
    const horses =
      Number.isFinite(horsesRaw) && horsesRaw >= 0 ? Math.floor(horsesRaw) : minPlayers;
    const startsWithinMs = startTime.getTime() - Date.now();
    const seedNow = horses > 0 && startsWithinMs <= mttHorsePrestartWindowMs(row);
    let seeded = 0;
    if (seedNow) {
      seeded = await this.horseSeeder.topUpWithHorses(createdId, horses);
    }

    console.log(
      `[ScheduledTournaments] Spawned "${row.name}" (${spawnKey}) start ${startTime.toISOString()} - ${
        seedNow ? `${seeded} horse(s) seeded` : 'open for registration, horses join at start'
      }`
    );
  }

  /**
   * INSERT the spawn key. UNIQUE(spawn_key) makes this the atomic claim: the
   * loser of any race gets 23505 and stands down. Any OTHER error also stands
   * down (fail closed) — a spawn we cannot prove unclaimed is not ours.
   */
  private async claimSpawn(scheduleId: string, spawnKey: string): Promise<boolean> {
    const { error } = await supabase
      .from('tournament_schedule_spawns')
      .insert({ schedule_id: scheduleId, spawn_key: spawnKey });
    if (!error) return true;
    const msg = error.message ?? '';
    if (error.code === '23505' || /duplicate key|unique constraint/i.test(msg)) return false;
    if (/SCHEDULE_RETIRED/i.test(msg)) {
      if (!this.retiredScheduleIds.has(scheduleId)) {
        this.retiredScheduleIds.add(scheduleId);
        console.log(
          `[ScheduledTournaments] schedule ${scheduleId.slice(0, 8)} refused by DB retired-schedule guard - remaining dates stand down`
        );
      }
      return false;
    }
    /* A SCHEDULE DELETED MID-PASS IS RETIRED, NOT FAILED (2026-10-03).
       The pass reads every active schedule once, then walks them for minutes.
       A schedule deleted in between (club deletion, the welcome/certification
       reset, an owner removing it) has no row for the spawn key to reference,
       and the claim answers 23503 on tournament_schedule_spawns_schedule_id_fkey.
       Nothing was spawned and nothing should be: the schedule is gone. This
       used to be reported as a failure once per pending date - 24 reports
       across 9 deleted schedules on 2026-10-03 - burying real spawn faults.
       Stand the rest of this schedule's dates down for the pass, quietly; the
       next pass does not read it at all. */
    if (
      (error.code === '23503' || /foreign key constraint/i.test(msg)) &&
      /tournament_schedule_spawns_schedule_id_fkey/.test(msg)
    ) {
      if (!this.retiredScheduleIds.has(scheduleId)) {
        this.retiredScheduleIds.add(scheduleId);
        console.log(
          `[ScheduledTournaments] schedule ${scheduleId.slice(0, 8)} was deleted during this pass - nothing spawned, its remaining dates stand down`
        );
      }
      return false;
    }
    reportError(
      new Error(`[ScheduledTournaments] spawn claim failed for ${spawnKey}: ${msg}`),
      'ScheduledTournaments.spawn_claim_failed'
    );
    return false;
  }

  // ─────────────────────────────────────────────────────────────────────────
  // CONFIG → ROW
  // ─────────────────────────────────────────────────────────────────────────

  private parseConfig(schedule: TournamentScheduleRow): Record<string, unknown> | null {
    let cfg = schedule.config;
    if (typeof cfg === 'string') {
      try {
        cfg = JSON.parse(cfg);
      } catch {
        cfg = null as unknown as Record<string, unknown>;
      }
    }
    if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) {
      reportError(
        new Error(
          `[ScheduledTournaments] schedule ${schedule.id.slice(0, 8)} config is not an object - skipping`
        ),
        'ScheduledTournaments.config_invalid'
      );
      return null;
    }
    return cfg as Record<string, unknown>;
  }

  /**
   * Map a schedule config (fn_create_tournament p_config key shapes) onto a
   * tournaments INSERT row, mirroring the column conventions of
   * TournamentRecurringService.createTournament / createSNG / createSpin and
   * fn_create_tournament exactly: variant per type ('mtt'/'freezeout' →
   * 'freezeout'), tournament_type MTT/SNG/SPIN, game_type via GAME_TYPE_MAP,
   * whole-chip buy-in split via buyInFor (spins fee-free, freerolls 0/0).
   *
   * Returns null (and logs) when the config cannot produce a sound tournament.
   */
  private async buildInsertRow(
    schedule: TournamentScheduleRow,
    cfg: Record<string, unknown>,
    startTime: Date
  ): Promise<Record<string, unknown> | null> {
    /* THE FIXED BOARD (Dan 2026-10-15): a schedule row may name one of the
       Midway Union's board templates instead of spelling a config out. The
       occurrence is built by the SAME builder the old board timer used, so it
       is that event column for column, at the schedule's fixed time. An
       unknown template is a refused occurrence, which pages like any other. */
    if (cfg.fixedBoard !== undefined) {
      const fixed = fixedBoardRow(schedule, cfg, startTime);
      if (!fixed) {
        reportError(
          new Error(
            `[ScheduledTournaments] schedule ${schedule.id.slice(0, 8)} names an unknown fixed-board template "${String(cfg.fixedBoard)}" - skipping`
          ),
          'ScheduledTournaments.unknown_fixed_board_template'
        );
        return null;
      }
      return fixed;
    }
    const linkedSatellite = isUnlimitedMtt({
      satellite_target_id: cfg.satellite_target_id,
      satelliteTargetId: cfg.satelliteTargetId,
      satellite_target: cfg.satellite_target,
      satelliteTarget: cfg.satelliteTarget,
    });
    const rawType = String(cfg.type ?? 'mtt')
      .trim()
      .toLowerCase();
    if (!KNOWN_TYPES.has(rawType)) {
      reportError(
        new Error(
          `[ScheduledTournaments] schedule ${schedule.id.slice(0, 8)} has unknown type "${rawType}" - skipping`
        ),
        'ScheduledTournaments.unknown_type'
      );
      return null;
    }
    const typeAliases: Record<string, string> = {
      mtt: 'freezeout',
      xmtt: 'freezeout',
      mtt_freezeout: 'freezeout',
      mtt_free_buy: 'freezeout',
      mtt_rebuy: 'rebuy',
      mtt_reentry: 'reentry',
      progressive: 'progressive_bounty',
      pko: 'progressive_bounty',
      mystery: 'mystery_bounty',
      hu_sng: 'sng',
      heads_up: 'sng',
    };
    const normalizedType = typeAliases[rawType] ?? rawType;
    const type =
      linkedSatellite && ['sng', 'spin', 'hu_sng', 'heads_up'].includes(normalizedType)
        ? 'satellite'
        : normalizedType;
    const isSpin = type === 'spin';
    const isSng = type === 'sng';
    const isSatellite = linkedSatellite || type === 'satellite';
    const isBountyType = ['bounty', 'progressive_bounty', 'mystery_bounty'].includes(type);
    if (
      isSatellite &&
      (isBountyType || asBool(cfg.isBounty) || asBool(cfg.isPko) || asBool(cfg.isMysteryBounty))
    ) {
      reportError(
        new Error(
          `[ScheduledTournaments] schedule ${schedule.id}: bounty satellite settlement is unsupported`
        ),
        'ScheduledTournaments.unsupported_bounty_satellite'
      );
      return null;
    }

    /**
     * ═══════════════════════════════════════════════════════════════════════
     *  A SPIN AND A HEADS-UP HAVE NO SCHEDULED TIME (Dan, 2026-09-01, BINDING)
     * ═══════════════════════════════════════════════════════════════════════
     *
     * Dan, verbatim: "SPINS AND HEADS UP DO NOT HAVE SCHEDULED TIMES THEY
     * START WHEN 3 PLAYERS HAVE BOUGHT IN AND PAID FOR SPINS, AND WHEN TWO
     * PLAYERS FOR HEADS UP."
     *
     * This is not a preference, it is what the format IS, and this path could
     * not honour it even by accident. Everything it writes is clock-shaped: a
     * TIMED schedule spawns at an `HH:MM` from start_times_utc, an INTERVAL
     * schedule at now + 5 minutes, and the restart clone at ended_at +
     * restart_every_minutes.
     *
     * Worse than wrong, it produced games that could not run. A seat-first
     * game is started by GameServer on paid seats alone -- `shouldStart =
     * isSngOrSpin ? seatFirstReady : maxReached || timeReached` -- and
     * seatFirstReady counts seats on an OPEN SEAT TABLE. Only
     * TournamentRecurringService.createSpin / createSNG create that table.
     * This path never has, so a row it spawned was invisible to the seat-first
     * gate and deliberately excluded from the clock gate: unstartable by both.
     * The live example was "Spin Royale", every 30 minutes, at a 25-chip stake
     * the Spin board does not even offer.
     *
     * The board is the creator for both formats and it runs continuously.
     * There is nothing for a schedule to add.
     */
    const isHeadsUpShape = isSng && clampInt(cfg.maxPlayers, 2, 10000, 0) <= HEADS_UP_SEATS;
    if (isSpin || isHeadsUpShape) {
      if (!this.refusedSeatFirstSchedules.has(schedule.id)) {
        this.refusedSeatFirstSchedules.add(schedule.id);
        reportError(
          new Error(
            `[ScheduledTournaments] schedule ${schedule.id.slice(0, 8)} asks for a ` +
              `${isSpin ? 'Spin' : 'heads-up'}, which has no scheduled time - it starts when ` +
              `${isSpin ? 'three players have' : 'two players have'} bought in. The board creates ` +
              `these continuously (TournamentRecurringService). Deactivate the schedule row.`
          ),
          'ScheduledTournaments.seat_first_format_refused'
        );
      }
      return null;
    }

    const configuredGame = cfg.gameVariant ?? 'nlh';
    const gameVariant = typeof configuredGame === 'string' ? configuredGame.toLowerCase() : '';
    // An explicit unsupported game must not silently become Hold'em. Resolve
    // this before spawnInstance claims a key or writes a tournament.
    if (!Object.hasOwn(GAME_TYPE_MAP, gameVariant)) {
      reportError(
        new Error(
          `[ScheduledTournaments] schedule ${schedule.id.slice(0, 8)} has unknown game variant "${String(configuredGame)}" - skipping`
        ),
        'ScheduledTournaments.unknown_game_variant'
      );
      return null;
    }
    const dbGameType = GAME_TYPE_MAP[gameVariant];

    // Explicit arrays win; otherwise a named preset resolves them. This keeps
    // schedule rows (and the seed migration) readable instead of embedding
    // full structure arrays in every config blob.
    const blindPreset = SCHEDULE_BLIND_PRESETS[String(cfg.blindPreset ?? '').toUpperCase()];
    const payoutPreset = SCHEDULE_PAYOUT_PRESETS[String(cfg.payoutPreset ?? '').toUpperCase()];
    let blinds =
      Array.isArray(cfg.blindStructure) && cfg.blindStructure.length > 0
        ? cfg.blindStructure
        : (blindPreset ?? []);
    let payouts =
      Array.isArray(cfg.payoutStructure) && cfg.payoutStructure.length > 0
        ? cfg.payoutStructure
        : (payoutPreset ?? []);
    /**
     * ═══════════════════════════════════════════════════════════════════════
     *  A ROW TYPED SPIN IS A SPIN (2026-08-31, Phase 3)
     * ═══════════════════════════════════════════════════════════════════════
     *
     * This path let a schedule pick ANY named blind preset for a row it then
     * stamped `tournament_type = 'SPIN'`. One schedule does exactly that --
     * "Spin Royale", active, every 30 minutes -- with `blindPreset:
     * "HYPER_TURBO"`, an MTT ladder that opens at 50/100 with a 15 ante and
     * doubles from there. A Spin's stack came from SPIN_TIERS at DRAW time
     * when this was written, so the draw handed those games a 300-chip stack
     * against a 100 big blind. (The stack now comes from the BOARD at
     * creation — SPIN_STACKS, Turbo 300 or Deep Stack 1000 — which changes
     * where the number is written, not the arithmetic that broke these
     * games.)
     *
     * Measured on production, every completed Spin Royale over three days:
     *
     *     96 of 96 games opened at big blind 100
     *     average starting depth  3.7 big blinds   (a spec spin starts at 15)
     *     average length          12.7 hands       (a spec spin plays 49.8)
     *
     * That is not a fast tournament, it is a coin flip wearing a Spin's name,
     * and it is charged as a Spin, booked against the Spin reserve pool, and
     * paid out on the Spin multiplier table. TournamentManagerBase rewrites a
     * Spin's blinds from spinSpec at start, but only on the draw path -- a row
     * that already carries a multiplier skips it -- so creation writing the
     * wrong ladder is not something a later stage reliably corrects.
     *
     * The format owns its structure. Same ladder, same shape, same 12 rows the
     * one true creation path (TournamentRecurringService.createSpin) writes,
     * so the two creators cannot disagree. A heads-up SNG gets the same
     * treatment from headsUpSpec, for the same reason.
     */
    if (isSpin) {
      const placeholderTier = SPIN_TIERS[0];
      blinds = Array.from({ length: 12 }, (_, i) => {
        const b = spinBlindsForLevel(i + 1);
        return {
          level: i + 1,
          smallBlind: b.small,
          bigBlind: b.big,
          ante: 0,
          duration: placeholderTier.levelMinutes * 60,
        };
      }) as typeof blinds;
      payouts = [{ place: 1, percentage: 100 }] as typeof payouts;
    } else if (isSng && clampInt(cfg.maxPlayers, 2, 10000, 0) <= HEADS_UP_SEATS) {
      blinds = HEADS_UP_BLIND_STRUCTURE as unknown as typeof blinds;
      payouts = HEADS_UP_PAYOUTS as typeof payouts;
    }

    if (blinds.length === 0 || payouts.length === 0) {
      reportError(
        new Error(
          `[ScheduledTournaments] schedule ${schedule.id.slice(0, 8)} missing blind/payout structure - skipping`
        ),
        'ScheduledTournaments.structure_missing'
      );
      return null;
    }

    /**
     * THE FIELD SIZE IS RESOLVED FIRST, because the price depends on it.
     * It used to be computed four lines BELOW the split that needs it, which
     * is why the rate could only ever be keyed on the format label.
     */
    /* SPIN_SEATS, not a config value: "SPINS ARE ALWAYS 3 HANDED" (Dan
       2026-08-19) and the multiplier maths, the reserve booking and the payout
       shape are all built around exactly three. A duel is two by the same
       argument -- see headsUpSpec. Everything else keeps its configured field. */
    // Keep the authored legacy write contract in both modes. The owning DB
    // insertion transaction normalizes MTT capacity to NULL after activation.
    const maxPlayers = isSpin
      ? SPIN_SEATS
      : clampInt(cfg.maxPlayers, 2, 10000, 0) || (isSng ? HEADS_UP_SEATS : 100);
    /**
     * MORE PAID PLACES THAN SEATS (2026-08-31 audit).
     *
     * Non-empty was the only test on this array. This service writes the row
     * DIRECTLY rather than through fn_create_tournament, so it never met that
     * function's `more_paid_places_than_players` guard — the one the modal
     * surfaces as "There are more paid places than players allowed to enter".
     * A schedule row carrying `"maxPlayers": 2` with a five-place preset would
     * have created a two-handed game paying five.
     *
     * Not live today: the only 2-seat seeded schedule uses HEADS_UP. It was a
     * gap in the writer, not an incident.
     *
     * As of the same day `tournaments_creation_guard` refuses this at the
     * DATABASE, so it can no longer reach a row from any of the four writers.
     * This check stays anyway, one layer earlier, because a refusal that
     * arrives as a Postgres error in a background poll names the constraint
     * and not the schedule — and the operator needs to know WHICH schedule is
     * misconfigured. Paying every seat is legal (a Spin pays 3 of 3); paying
     * more places than can enter is not.
     */
    if ((isSng || isSpin) && payouts.length > maxPlayers) {
      reportError(
        new Error(
          `[ScheduledTournaments] schedule ${schedule.id.slice(0, 8)} pays ${payouts.length} places on ${maxPlayers} seats - skipping`
        ),
        'ScheduledTournaments.more_paid_places_than_players'
      );
      return null;
    }
    const requestedMinPlayers = Math.max(clampInt(cfg.minPlayers, 2, 10000, 3), 2);
    let minPlayers =
      isSng || isSpin
        ? Math.min(requestedMinPlayers, maxPlayers)
        : Math.max(3, requestedMinPlayers);

    /**
     * ═══════════════════════════════════════════════════════════════════════
     *  THIS IS THE PATH THAT ACTUALLY CHARGED THE WRONG RAKE
     * ═══════════════════════════════════════════════════════════════════════
     *
     * Whole-chip pricing. buyIn is the TOTAL the player pays; 0 stays a freeroll
     * with 0/0 columns, and a spin's fee lives in its multiplier distribution
     * rather than the fee column.
     *
     * Until 2026-08-27 this called `buyInFor(buyIn)` — the 10% default — for
     * every format including a two-seat SNG. Six creation paths computed a
     * heads-up fee, five of them at 10%, and for four of those it was only a
     * misquote: `fn_create_tournament` is authoritative, knows the rule, and
     * rewrote the split before it reached a column.
     *
     * THIS ONE DOES NOT GO THROUGH THE RPC. It builds the row and writes
     * `buy_in_amount` / `buy_in_fee` directly, so any schedule row carrying
     * `type: 'sng'` with two seats produced a REAL 10% heads-up game — twice the
     * rake Dan set, charged to real players, on a recurring schedule. Measured
     * 2026-08-27: 18 heads-up scheduled rows written at 6.67% instead of 5%.
     *
     * rakeRateFor is now the single source of truth for which rate a format
     * pays, and it is keyed on seats rather than on the word "SNG".
     */
    const buyIn = wholeChips(cfg.buyIn);
    const rakeRate = rakeRateFor({
      tournamentType: isSng ? 'SNG' : isSpin ? 'SPIN' : 'MTT',
      variant: type,
      maxPlayers,
    });
    const split = buyIn > 0 ? buyInFor(buyIn, rakeRate) : { total: 0, prize: 0, fee: 0 };
    // rakeRateFor already returns 0 for a Spin, so these two ternaries are now
    // belt and braces rather than the rule. Kept because the whole buy-in
    // reaching buy_in_amount (rather than a snapped `split.prize`) is a Spin
    // invariant the tournaments_spin_no_extra_rake constraint enforces, and it
    // should not depend on a helper somewhere else staying correct.
    let buyInAmount = isSpin ? buyIn : split.prize;
    let buyInFee = isSpin ? 0 : split.fee;

    // All engine creators use the same cent allocation and entry-fee cap.
    let bountyAmount = 0;
    if (isBountyType) {
      try {
        bountyAmount = mttBountyAmount(split, cfg);
      } catch (error) {
        reportError(
          new Error(
            `[ScheduledTournaments] schedule ${schedule.id.slice(0, 8)} invalid bounty allocation: ${String(error)}`
          ),
          'ScheduledTournaments.bounty_invalid'
        );
        return null;
      }
    }
    // Mystery range: config carries MULTIPLIERS, the columns store MONEY
    // (multiplier x head) — the 2026-08-21 advertised-range convention.
    const mbMinMult =
      Number(cfg.mysteryBountyMin) > 0 ? Number(cfg.mysteryBountyMin) : MYSTERY_MIN_MULT;
    const mbMaxMult =
      Number(cfg.mysteryBountyMax) > 0 ? Number(cfg.mysteryBountyMax) : MYSTERY_MAX_MULT;
    const mysteryMin =
      type === 'mystery_bounty' ? Math.round(bountyAmount * mbMinMult * 100) / 100 : 0;
    const mysteryMax =
      type === 'mystery_bounty' ? Math.round(bountyAmount * mbMaxMult * 100) / 100 : 0;

    // Satellite: resolve the target by name prefix at spawn time. No target =
    // no spawn — never create a broken satellite.
    let satelliteTargetId: string | null = null;
    let satelliteSeats: number | null = null;
    let eventName = String(cfg.name ?? schedule.name);
    if (isSatellite) {
      const targetName = String(cfg.satelliteTargetName ?? '').trim();
      const targetObject = cfg.satelliteTarget ?? cfg.satellite_target;
      const targetRecord =
        targetObject && typeof targetObject === 'object'
          ? (targetObject as Record<string, unknown>)
          : {};
      const rawTargetId =
        cfg.satelliteTargetId ??
        cfg.satellite_target_id ??
        targetRecord.tournamentId ??
        targetRecord.tournament_id ??
        (typeof targetObject === 'string' ? targetObject : null);
      const targetId = typeof rawTargetId === 'string' ? rawTargetId.trim() : '';
      const target =
        targetName || targetId
          ? await this.resolveSatelliteTarget(schedule, targetName, targetId, startTime)
          : null;
      if (!target) {
        /* A CANCELLED TARGET IS NOT A TARGET THAT HAS NOT ARRIVED YET
           (2026-10-16 audit). Staff cancelled the Midway Union's Sunday 200
           Deep Stack for 2026-10-18 on 2026-10-13; its schedule had already
           spawned that date, so nothing replaced it, and all three of its
           daily satellites waited - silently, by the rule below - for three
           days. Waiting is right when the target simply has not been
           published yet. When the very event a feeder would award seats in
           was cancelled, the feeder will not run until somebody acts, and
           that is a scheduled event that will not exist: it pages, naming
           the cancelled target, inside the usual one-hour window. */
        const cancelled = targetName
          ? await this.cancelledSatelliteTarget(schedule, targetName, startTime)
          : null;
        if (cancelled) {
          const reason =
            `its target "${cancelled.name}" at ${cancelled.start_time} was cancelled and no ` +
            `replacement is on the board, so this satellite has no seat to award`;
          const logKey = `${schedule.id}:${cancelled.id}`;
          if (!this.reportedCancelledTargets.has(logKey)) {
            this.reportedCancelledTargets.add(logKey);
            reportError(
              new Error(`[ScheduledTournaments] schedule ${schedule.id.slice(0, 8)}: ${reason}`),
              'ScheduledTournaments.satellite_target_cancelled'
            );
          }
          this.refusalReasons.set(occurrenceKey(schedule.id, startTime), reason);
          return null;
        }
        console.log(
          `[ScheduledTournaments] schedule ${schedule.id.slice(0, 8)}: no pre-start satellite target matching "${targetName}" - skipping this spawn`
        );
        this.waitingForSatelliteTarget.add(occurrenceKey(schedule.id, startTime));
        return null;
      }
      satelliteTargetId = target.id;
      if (buyIn > 0) {
        const entry = satelliteEntryValue(target.entryValue, buyIn);
        const satelliteSplit = buyInFor(entry, rakeRate);
        buyInAmount = satelliteSplit.prize;
        buyInFee = satelliteSplit.fee;
        minPlayers = Math.max(minPlayers, Math.ceil(target.entryValue / buyInAmount));
        eventName = eventName.replace(/(Satellite)\s+\d+(?:\.\d+)?$/i, `$1 ${entry}`);
      }
      const seats = clampInt(cfg.satelliteSeats ?? targetRecord.seatsAwarded, 1, 10000, 0);
      satelliteSeats = seats > 0 ? seats : null;
    }

    const isRebuy = type === 'rebuy' || asBool(cfg.isRebuy) || asBool(cfg.rebuy);
    const isReentry = type === 'reentry' || isRebuy || asBool(cfg.isReentry);
    // Owner 2026-12-07: every rebuy tournament includes an add-on.
    const addOn = isRebuy || asBool(cfg.addOnAvailable) || asBool(cfg.addOn);
    const lateRegLevels = isSng || isSpin ? 0 : clampInt(cfg.lateRegistrationLevels, 0, 100, 8);

    const restartEveryRaw = Number(cfg.restartEveryMinutes);
    const restartEvery =
      Number.isFinite(restartEveryRaw) &&
      restartEveryRaw >= 5 &&
      restartEveryRaw <= RESTART_MAX_MINUTES
        ? Math.round(restartEveryRaw)
        : null;

    const maxRebuysRaw = Number(cfg.maxRebuys);
    const maxReentriesRaw = Number(cfg.maxReentries);
    if (!isSng && !isSpin) validateMttBlindStructure(blinds, cfg.startingStack ?? 10000);

    const row: Record<string, unknown> = {
      club_id: schedule.club_id,
      // Union events name the union explicitly at creation, exactly as the
      // recurring service learned to on 2026-08-19.
      union_id: schedule.union_id ?? null,
      is_xmtt: !!schedule.union_id,
      schedule_id: schedule.id,
      name: eventName,
      game_type: dbGameType,
      variant: type,
      // Scheduled satellites retain the existing MTT writer shape in both ABIs.
      // Their target and variant identify the feeder; SATELLITE/sng is the
      // separately purchased legacy seat-first contract.
      tournament_type: isSng ? 'SNG' : isSpin ? 'SPIN' : 'MTT',
      buy_in_amount: buyInAmount,
      buy_in_fee: buyInFee,
      guaranteed_prize: wholeChips(cfg.guaranteedPrize ?? cfg.guarantee),
      starting_chips: clampInt(cfg.startingStack, 1, 100_000_000, 10000),
      max_players: maxPlayers,
      min_players: minPlayers,
      current_players: 0,
      status: 'REGISTERING',
      blind_structure: blinds,
      ...mttSpeedColumns(blinds),
      payout_structure: payouts,
      payout_percent:
        isSng || isSpin || type === 'satellite'
          ? nonMttPayoutPercent(cfg.payoutPercent)
          : mttPayoutPercent(cfg.payoutPercent),
      payout_depth_percent:
        isSng || isSpin || type === 'satellite' ? null : mttPayoutDepthPercent(cfg.payoutPercent),
      start_time: startTime.toISOString(),
      late_reg_levels: lateRegLevels,
      late_reg_mins: mttLateRegistrationMinutes(blinds, lateRegLevels),
      is_bounty: isBountyType,
      is_pko: type === 'progressive_bounty',
      is_mystery_bounty: type === 'mystery_bounty',
      ...(type === 'mystery_bounty' ? mysteryBountyCreationColumns(cfg) : {}),
      bounty_amount: bountyAmount,
      mystery_bounty_min: mysteryMin,
      mystery_bounty_max: mysteryMax,
      // Rebuy / add-on: cost and chips default to the snapped total and the
      // starting stack, matching what process_tournament_rebuy computes.
      is_rebuy: isRebuy,
      is_reentry: isReentry,
      rebuy_cost:
        isRebuy || isReentry
          ? isSatellite
            ? buyInAmount + buyInFee
            : wholeChips(cfg.rebuyCost) || split.total
          : null,
      rebuy_chips:
        isRebuy || isReentry
          ? clampInt(cfg.rebuyChips, 1, 100_000_000, 0) ||
            clampInt(cfg.startingStack, 1, 100_000_000, 10000)
          : null,
      rebuy_levels: isRebuy ? clampInt(cfg.rebuyLevels, 1, 100, 6) : null,
      add_on_available: addOn,
      /**
       * BOTH SPELLINGS (2026-09-02). tournament_schedules.config rows written
       * by the DSS freeroll schedules spell these `addonCost` / `addonChips` /
       * `addonLevels`, while this reader only knew `addOnCost` / `addOnChips`
       * / `addOnLevels`. The price and chips therefore fell through to the
       * defaults on every spawn: a $1 add-on became `split.total`, which on a
       * freeroll is 0 - 58 events gave the add-on away free - and 10,000
       * add-on chips became the 5,000 starting stack. Read both keys; the
       * camel-cased one wins when both are present.
       */
      addon_cost: addOn
        ? isSatellite
          ? buyInAmount + buyInFee
          : wholeChips(cfg.addOnCost ?? cfg.addonCost) || wholeChips(cfg.rebuyCost) || split.total
        : null,
      /* AN ADD-ON PAYS THE STARTING STACK, EXACTLY (Dan 2026-11-01): "THE ADD
         ON SHOULD BE THE SAME AMOUNT OF CHIPS THAT YOU START WITH IN THE
         TOURNAMENT, NEVER LESS" and it "CAN NEVER EXCEED" it. A template's
         configured add-on chips no longer apply. */
      addon_chips: addOn ? clampInt(cfg.startingStack, 1, 100_000_000, 10000) : null,
      addon_levels: addOn ? clampInt(cfg.addOnLevels ?? cfg.addonLevels, 1, 100, 1) : null,
      satellite_target_id: satelliteTargetId,
      satellite_seats: satelliteSeats,
      // ── Parity columns (2026-08-22), clamped like fn_create_tournament ──
      short_description: String(cfg.shortDescription ?? '').trim() || null,
      is_vip_only: asBool(cfg.isVipOnly),
      ban_chat: asBool(cfg.banChat),
      all_in_or_fold: asBool(cfg.allInOrFold),
      label_as_new: asBool(cfg.labelAsNew),
      hide_club_name: asBool(cfg.hideClubName),
      action_time_seconds: clampInt(cfg.actionTimeSeconds, 5, 60, 15),
      /**
       * 2026-08-27: the default was a flat 9, which is right for an MTT and
       * wrong for every game that fits at ONE table. A two-seat SNG scheduled
       * here was written claiming nine seats, and TournamentBrainContext then
       * resolved it to 'mtt' — the horses played a duel with ICM and bubble
       * ranges. A single-table format defaults to its own field size; an MTT is
       * unchanged.
       */
      table_size: clampInt(
        cfg.tableSize,
        2,
        10,
        isSng || isSpin ? Math.min(10, Math.max(2, maxPlayers)) : 9
      ),
      accelerated_mtt: asBool(cfg.acceleratedMtt),
      addon_break_minutes: 1,
      big_blind_ante: asBool(cfg.bigBlindAnte),
      authorized_to_register: asBool(cfg.authorizedToRegister),
      early_bird_enabled: asBool(cfg.earlyBirdEnabled),
      early_bird_chips: Math.max(0, clampInt(cfg.earlyBirdChips, 0, 100_000_000, 0)),
      bubble_protection: asBool(cfg.bubbleProtection),
      final_table_deal_enabled: asBool(cfg.finalTableDealEnabled),
      restart_every_minutes: restartEvery,
      /**
       * A SHORT FORMAT NEVER TAKES THE :55 BREAK (2026-08-31, Phase 3).
       *
       * Three places had an opinion and only one was consulted: the seed rows
       * said `true`, the docs said heads-up takes the break, and the ENGINE
       * refuses it on format (`breakEligibility.ts` -- a Spin or a duel is
       * never eligible, whatever the column says). The engine is right; the row
       * was drift. Written honestly now so a reader of the row and a reader of
       * the code reach the same conclusion. See headsUpSpec
       * HEADS_UP_SYNCHRONIZED_BREAKS.
       */
      synchronized_breaks:
        isSpin || isSng
          ? false
          : cfg.synchronizedBreaks === undefined
            ? true
            : asBool(cfg.synchronizedBreaks),
      max_rebuys: Number.isFinite(maxRebuysRaw) ? Math.max(0, Math.round(maxRebuysRaw)) : null,
      max_reentries: Number.isFinite(maxReentriesRaw)
        ? Math.max(0, Math.round(maxReentriesRaw))
        : null,
      is_pinned: asBool(cfg.isFeatured),
      // FREEROLLS ARE FREE BUY (Dan 2026-09-02): 0 to enter, rebuys and
      // add-ons on at 1 chip each, whatever the schedule config says. Spread
      // LAST so it wins over every rebuy/add-on key above. Empty for any paid
      // event, any Spin and any SNG. The zz_freerolls_are_free_buy trigger is
      // the backstop; this is the mechanism.
      ...freeBuyColumns({
        buyIn: buyInAmount + buyInFee,
        tournamentType: isSng ? 'SNG' : isSpin ? 'SPIN' : 'MTT',
        variant: type,
        startingStack: clampInt(cfg.startingStack, 1, 100_000_000, 10000),
        rebuyChips: clampInt(cfg.rebuyChips, 1, 100_000_000, 0),
        addOnChips: clampInt(cfg.addOnChips ?? cfg.addonChips, 1, 100_000_000, 0),
        rebuyLevels: clampInt(cfg.rebuyLevels, 1, 100, 0),
        addOnLevels: clampInt(cfg.addOnLevels ?? cfg.addonLevels, 1, 100, 0),
        maxRebuys: Number.isFinite(maxRebuysRaw) ? Math.round(maxRebuysRaw) : null,
      }),
    };

    if (isSpin) {
      // Spin rows mirror createSpin: the draw happens at start in
      // TournamentManagerBase, so the row is honest about not knowing yet.
      row.spin_multiplier = null;
      row.spin_locked_tiers = null;
      row.max_players = 3;
      row.min_players = 3;
      // Forced with the seat count it forces: a Spin is 3-handed by definition,
      // so a table_size carried in from cfg cannot be allowed to disagree.
      row.table_size = 3;
    }

    return withMidwayStructure(row, cfg);
  }

  /**
   * The nearest pre-start tournament in the schedule's club/union whose name
   * starts with the configured prefix. Union schedules search the union's
   * events; club schedules search the club's.
   */
  /** Schedule identity survives changed GTD labels and prevents a reduced 5K
   * event being confused with the separate original 2.5K event. */
  private async satelliteTargetScheduleIds(
    schedule: TournamentScheduleRow,
    name: string
  ): Promise<string[] | null> {
    let query = supabase.from('tournament_schedules').select('id').eq('name', name);
    query = schedule.union_id
      ? query.eq('union_id', schedule.union_id)
      : query.eq('club_id', schedule.club_id);
    const { data, error } = await query;
    if (error) return null;
    return (data ?? []).map((row: { id: string }) => row.id);
  }

  private async resolveSatelliteTarget(
    schedule: TournamentScheduleRow,
    namePrefix: string,
    targetId?: string,
    feederStartTime?: Date
  ): Promise<{ id: string; entryValue: number; nativeEntryValue: number } | null> {
    const targetSchedules =
      !targetId && namePrefix ? await this.satelliteTargetScheduleIds(schedule, namePrefix) : [];
    if (targetSchedules === null) return null;
    let query = supabase
      .from('tournaments')
      .select(
        'format_contract, id, name, start_time, tournament_type, variant, max_players, buy_in_amount, buy_in_fee, satellite_target_id, satellite_target, is_bounty, is_pko, is_mystery_bounty, is_premium_spin'
      )
      .in('status', ['ANNOUNCED', 'REGISTERING'])
      .gt(
        'start_time',
        new Date(Math.max(Date.now(), feederStartTime?.getTime() ?? 0)).toISOString()
      )
      .order('start_time', { ascending: true })
      .limit(1);
    query = targetId
      ? query.eq('id', targetId)
      : targetSchedules.length
        ? query.in('schedule_id', targetSchedules)
        : query.ilike('name', `${namePrefix.replace(/[%_]/g, '')}%`);
    query = schedule.union_id
      ? query.eq('union_id', schedule.union_id)
      : query.eq('club_id', schedule.club_id);
    const { data, error } = await query.maybeSingle();
    if (error || !data) return null;
    // A union event is never a Diamond event; a club schedule's target is in
    // the schedule's own club. Read its currency before comparing prices;
    // an unread club cannot supply a denomination.
    const diamondHost = !schedule.union_id ? await this.scheduleIsDiamondArena(schedule) : false;
    if (diamondHost === null) return null;
    if (
      !isPersistedUnlimitedMtt(data) ||
      data.satellite_target_id ||
      data.satellite_target ||
      !satelliteTargetIsDeliverable({ ...(data as SatelliteTargetRow), diamond_host: diamondHost })
    )
      return null;
    return {
      id: data.id as string,
      nativeEntryValue: Number(data.buy_in_amount) + Number(data.buy_in_fee),
      entryValue:
        (Number(data.buy_in_amount) + Number(data.buy_in_fee)) /
        (diamondHost ? DIAMOND_ARENA_DIAMONDS_PER_CHIP : 1),
    };
  }

  /**
   * The nearest CANCELLED event after the feeder's start that the feeder
   * would otherwise have targeted (same name prefix, same club or union).
   * Only asked once resolveSatelliteTarget found no live target, so a hit
   * means the very next target was cancelled and nothing replaced it. Null
   * when there is none, or when the read failed (a failed read keeps the
   * old, quiet wait rather than paging on a guess).
   */
  private async cancelledSatelliteTarget(
    schedule: TournamentScheduleRow,
    namePrefix: string,
    feederStartTime: Date
  ): Promise<{ id: string; name: string; start_time: string } | null> {
    const targetSchedules = await this.satelliteTargetScheduleIds(schedule, namePrefix);
    if (targetSchedules === null) return null;
    let query = supabase
      .from('tournaments')
      .select('id, name, start_time')
      .in('status', ['CANCELLED', 'CANCELED'])
      .gt('start_time', new Date(Math.max(Date.now(), feederStartTime.getTime())).toISOString())
      .order('start_time', { ascending: true })
      .limit(1);
    query = targetSchedules.length
      ? query.in('schedule_id', targetSchedules)
      : query.ilike('name', `${namePrefix.replace(/[%_]/g, '')}%`);
    query = schedule.union_id
      ? query.eq('union_id', schedule.union_id)
      : query.eq('club_id', schedule.club_id);
    const { data, error } = await query.maybeSingle();
    if (error || !data) return null;
    return data as { id: string; name: string; start_time: string };
  }

  // ─────────────────────────────────────────────────────────────────────────
  // RESTART-EVERY — clone completed manual tournaments that asked to repeat
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * Columns copied verbatim from the completed instance onto its clone. This
   * is the full config surface of a tournaments row — everything except
   * lifecycle state (status, players, prize pool, timestamps, break flags).
   */
  private static readonly RESTART_COPY_COLUMNS = [
    'club_id',
    'union_id',
    'is_xmtt',
    'name',
    'game_type',
    'variant',
    'tournament_type',
    'buy_in_amount',
    'buy_in_fee',
    'starting_chips',
    'max_players',
    'min_players',
    'blind_structure',
    'payout_structure',
    'payout_percent',
    'payout_depth_percent',
    'guaranteed_prize',
    'late_reg_levels',
    'late_reg_mins',
    'rebuy_levels',
    'is_rebuy',
    'is_reentry',
    'rebuy_cost',
    'rebuy_chips',
    'add_on_available',
    'addon_cost',
    'addon_chips',
    'addon_levels',
    'is_bounty',
    'bounty_amount',
    'is_pko',
    'is_mystery_bounty',
    'mystery_bounty_min',
    'mystery_bounty_max',
    'mystery_bounty_profile',
    'mystery_bounty_activation',
    'mystery_bounty_activation_value',
    'mystery_bounty_pool_percent',
    'mystery_bounty_regular_pool_percent',
    'mystery_bounty_top_percent',
    'spin_type',
    'satellite_target_id',
    'satellite_target',
    'satellite_seats',
    'is_private',
    'short_description',
    'is_vip_only',
    'ban_chat',
    'all_in_or_fold',
    'label_as_new',
    'hide_club_name',
    'action_time_seconds',
    'table_size',
    'accelerated_mtt',
    'addon_break_minutes',
    'big_blind_ante',
    'authorized_to_register',
    'early_bird_enabled',
    'early_bird_chips',
    'bubble_protection',
    'final_table_deal_enabled',
    'restart_every_minutes',
    'synchronized_breaks',
    'max_rebuys',
    'max_reentries',
    'is_multi_day',
    'total_days',
    'is_pinned',
  ] as const;

  private async processRestartEvery(): Promise<void> {
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const { data: candidates, error } = await supabase
      .from('tournaments')
      .select('*')
      .not('restart_every_minutes', 'is', null)
      .eq('status', 'COMPLETED')
      .is('schedule_id', null)
      .gte('ended_at', since);
    if (error || !candidates) return; // fail closed

    for (const old of candidates as Array<Record<string, unknown>>) {
      try {
        await this.maybeRestartTournament(old);
      } catch (err: unknown) {
        reportError(
          new Error(
            `[ScheduledTournaments] restart of ${String(old.id).slice(0, 8)} failed: ${(err as Error)?.message ?? err}`
          ),
          'ScheduledTournaments.restart_failed'
        );
      }
    }
  }

  private async maybeRestartTournament(old: Record<string, unknown>): Promise<void> {
    if (typeof old.id !== 'string' || !old.id || !old.ended_at || !old.club_id || !old.name) return;
    const deferralKey = `restart:${old.id}`;
    if (!(await this.guaranteeBackoff.shouldAttempt(deferralKey, this.readFundingBank))) return;

    /**
     * A SEAT-FIRST FORMAT IS NEVER RESTARTED ON A CLOCK (Dan, 2026-09-01).
     *
     * This clone writes `start_time = max(now + 2min, ended_at +
     * restart_every_minutes)`, which is a scheduled time by construction, and
     * it copies the row's columns without ever creating the open-seat table
     * the seat-first start gate counts. A cloned Spin or heads-up is therefore
     * a game that cannot start: invisible to the seat gate, excluded from the
     * clock gate. The board already replaces both continuously the moment one
     * finishes, which is what "restart" was reaching for.
     */
    // A restart is a new admission: an unqualified historical row cannot
    // choose its child format from labels or an old numeric capacity.
    readPersistedTournamentFormatContract(old);
    if (isPersistedSeatFirst(old)) return;

    const endedAt = new Date(String(old.ended_at));

    // Never while a same-named event is live in the same club.
    const { count: liveCount, error: liveErr } = await supabase
      .from('tournaments')
      .select('id', { count: 'exact', head: true })
      .eq('club_id', old.club_id)
      .eq('name', old.name)
      .in('status', ['ANNOUNCED', ...LIVE_STATUSES]);
    if (liveErr || liveCount === null || liveCount === undefined || liveCount > 0) return;

    // The immediate source identity, enforced in the insert transaction,
    // survives ambiguous transport and prevents concurrent restart children.
    const { count: cloneCount, error: cloneErr } = await supabase
      .from('tournaments')
      .select('id', { count: 'exact', head: true })
      .eq('restart_source_id', old.id);
    if (cloneErr || cloneCount === null || cloneCount === undefined || cloneCount > 0) return;

    const restartMinutes = Number(old.restart_every_minutes) || 0;

    /**
     * A GUARANTEED CLONE MUST OUTLIVE ONE OVERLAY-GUARD CYCLE (2026-09-02).
     *
     * `guaranteed_prize` is in RESTART_COPY_COLUMNS, so a restarted clone
     * inherits the guarantee - and this line used to publish it two minutes
     * before the gun. HorseOverlayGuard polls `fn_overlay_at_risk` every two
     * minutes and MttPrestartRamp ticks every 45 seconds, so a two-minute-old
     * event gets AT MOST one attempt and usually none. Both guards were
     * working; they were being handed an event that no longer existed in the
     * future by the time they looked.
     *
     * Measured over 2026-08-31..2026-09-02: 553 of 554 guaranteed events ran
     * an overlay, ~22,300 chips a day. 165 of ~195 (85%) had been published
     * between 0.8 and 5.0 minutes before start; the four published at the
     * intended MTT_PUBLISH_LEAD_MS are not in the bleed.
     *
     * November 1: every restarted MTT also preserves its signup window,
     * including a zero-guarantee paid event (one hour) or free entry (hours).
     * Other formats retain their existing restart rule.
     */
    const oldStartMs = old.start_time ? Date.parse(String(old.start_time)) : NaN;
    const startTime = new Date(
      restartCloneStartMs({
        restartMinutes,
        endedAtMs: endedAt.getTime(),
        startTimeMs: Number.isFinite(oldStartMs) ? oldStartMs : null,
        nowMs: Date.now(),
        guaranteedPrize: Number(old.guaranteed_prize) || 0,
        prestartLeadMs: isPersistedUnlimitedMtt(old) ? mttHorsePrestartWindowMs(old) : undefined,
      })
    );

    const row: Record<string, unknown> = {
      restart_source_id: old.id,
      current_players: 0,
      status: 'REGISTERING',
      start_time: startTime.toISOString(),
      schedule_id: null,
    };
    for (const col of ScheduledTournamentService.RESTART_COPY_COLUMNS) {
      if (old[col] !== undefined) row[col] = old[col];
    }
    const targetId = row.satellite_target_id ?? row.satellite_target;
    if (targetId) {
      // The restarted row is the SATELLITE: a satellite is never itself a
      // bounty or Spin event, whatever its target is (2026-10-16).
      if (!satelliteSourceIsSupported(old as unknown as SatelliteTargetRow)) return;
      const target = await this.resolveSatelliteTarget(
        {
          id: String(old.id),
          club_id: String(old.club_id),
          union_id: typeof old.union_id === 'string' ? old.union_id : null,
        } as TournamentScheduleRow,
        '',
        String(targetId),
        startTime
      );
      if (!target) return;
      row.satellite_target_id = target.id;
      if (isPersistedUnlimitedMtt(old) && Number(row.buy_in_amount) + Number(row.buy_in_fee) > 0) {
        const entry = satelliteEntryValue(
          target.nativeEntryValue,
          Number(row.buy_in_amount) + Number(row.buy_in_fee)
        );
        const currentEntry = Number(row.buy_in_amount) + Number(row.buy_in_fee);
        const priced =
          entry === currentEntry
            ? { total: currentEntry, prize: Number(row.buy_in_amount), fee: Number(row.buy_in_fee) }
            : buyInFor(entry, 0.1);
        row.buy_in_amount = priced.prize;
        row.buy_in_fee = priced.fee;
        if (entry !== currentEntry) {
          if (row.is_rebuy || row.is_reentry) row.rebuy_cost = entry;
          if (row.add_on_available) row.addon_cost = entry;
        }
        row.min_players = Math.max(
          Number(row.min_players) || 3,
          Math.ceil(target.nativeEntryValue / priced.prize)
        );
        row.name = String(row.name).replace(/(Satellite)\s+\d+(?:\.\d+)?$/i, `$1 ${entry}`);
      }
    } else if (
      String(row.tournament_type ?? '').toUpperCase() === 'SATELLITE' ||
      String(row.variant ?? '').toLowerCase() === 'satellite'
    ) {
      return;
    }
    const cloneBlinds =
      typeof row.blind_structure === 'string'
        ? JSON.parse(row.blind_structure)
        : row.blind_structure;
    if (isPersistedUnlimitedMtt(old)) validateMttBlindStructure(cloneBlinds, row.starting_chips);
    if (Array.isArray(cloneBlinds)) Object.assign(row, mttSpeedColumns(cloneBlinds));

    // A legacy instance can carry a pre-floor fee split (e.g. 22+3 = 12%)
    // that tournaments_rake_within_10_pct now rejects on INSERT — the clone
    // would fail on every poll for 24 hours. Re-cut the fee from the same
    // player-paid total (floor 10%, splitBuyIn's arithmetic without the
    // ladder snap — a manual event keeps its price). Compliant splits,
    // including every spin's fee-free 0, pass through untouched.
    //
    // CENTS FIX 2026-08-26: this block used to floor the cap to WHOLE chips
    // (Math.floor((amt+fee)*0.1)), so a restarted 1-chip game saw its 0.10
    // fee "exceed" a cap of 0 and had the fee silently folded into the prize
    // — undoing Dan's 2026-08-25 fractional-fee rule on every restart of the
    // micro rungs. The cap now floors to CENTS, same as feeToCents, and the
    // player-paid total is preserved to the cent (a legacy 19.80 stays 19.80
    // — clampRakeToCap is NOT used here because it whole-rounds the total).
    {
      /**
       * THE CAP IS THE FORMAT'S OWN RATE (2026-08-31, Phase 3).
       *
       * This floored at a flat 0.1 -- the DB constraint's number, which covers
       * every shape at once. A two-seat game pays 5% (headsUpSpec), so a
       * legacy heads-up row carrying a 10% split was re-cut to... 10%, and the
       * clone was written at twice the rake Dan set. The row's own seats decide
       * the rate here exactly as they do at creation, through the one helper
       * that knows the rule.
       */
      const amt = Number(row.buy_in_amount) || 0;
      const fee = Number(row.buy_in_fee) || 0;
      const total = Math.round((amt + fee) * 100) / 100;
      const cloneRate = rakeRateFor({
        tournamentType: String(row.tournament_type ?? ''),
        variant: String(row.variant ?? ''),
        maxPlayers: Number(row.max_players) || 0,
      });
      const cap = Math.floor(total * cloneRate * 100 + 1e-9) / 100;
      if (fee > cap) {
        row.buy_in_amount = Math.round((total - cap) * 100) / 100;
        row.buy_in_fee = cap;
      }
    }

    const { data: created, error: insertErr } = await supabase
      .from('tournaments')
      .insert(withLockedLevelClock(withMidwayStructure(row)))
      .select('id')
      .maybeSingle();
    if (insertErr || !created) {
      const msg = insertErr?.message ?? 'unknown';
      if (insertErr?.code === '23505' || /duplicate key|unique constraint/i.test(msg)) {
        this.guaranteeBackoff.settled(deferralKey);
        return; // concurrent restart won the race — the clone exists
      }
      reportError(
        new Error(
          `[ScheduledTournaments] restart insert failed for ${String(old.id).slice(0, 8)}: ${msg}`
        ),
        'ScheduledTournaments.restart_insert_failed'
      );
      // Same pop-up rule as the scheduled spawn path: a guarantee refusal must
      // reach the owners, and the raising trigger cannot write it itself.
      if (isGuaranteeBankRefusal(msg) && (row as { club_id?: string }).club_id) {
        await this.guaranteeBackoff.refused(
          deferralKey,
          String((row as { club_id?: string }).club_id),
          msg,
          this.readFundingBank
        );
        const { error: notifyErr } = await supabase.rpc('fn_notify_guarantee_bank_short', {
          p_club_id: (row as { club_id?: string }).club_id,
        });
        if (notifyErr) {
          reportError(
            new Error(`restart guarantee refusal could not notify: ${notifyErr.message}`),
            'ScheduledTournaments.guarantee_notify_failed'
          );
        }
      } else {
        this.guaranteeBackoff.settled(deferralKey);
      }
      return;
    }
    this.guaranteeBackoff.settled(deferralKey);

    // No horse seeding here: restart clones are manual club events, and
    // GameServer's past-start top-up fills any short field once the clock hits.
    console.log(
      `[ScheduledTournaments] Restarted "${old.name}" as ${String(created.id).slice(0, 8)} - start ${startTime.toISOString()} (restart:${String(old.id).slice(0, 8)})`
    );
  }
}
