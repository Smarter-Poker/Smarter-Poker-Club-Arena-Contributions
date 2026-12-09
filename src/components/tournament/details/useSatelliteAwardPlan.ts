import { isSatelliteEvent } from '../../../../server/src/tournament/isSatelliteEvent';
import { useEffect, useState } from 'react';
import { supabase } from '../../../lib/supabase';
import { reportError } from '../../../utils/errorReporter';
import { runWithRequestDeadline } from '../../../utils/requestDeadline';
import { readLocalSession } from '../../../lib/authUtils';
import { subscribeTournamentStandings } from '../../../services/tournamentStandingsUpdates';
import { exactChips, formatPrizeAtUnit } from '../../../utils/format';
import {
  CHIP_UNIT_CENTS,
  normalizeUnitCents,
} from '../../../../server/src/tournament/tournamentUnit';

/**
 * THE PLAN A SATELLITE IS ACTUALLY PAYING (Dan 2026-12-08).
 *
 * Dan: "the rewards inside of satellites is broken. it doesn't show how many
 * places are paid out after the rebuy period ends" and "there was a smaller
 * left over amount, but that needs to be displayed inside the 'rewards'".
 *
 * When entry closes the database freezes the award plan once
 * (fn_materialize_satellite_entitlements_locked): `seats` tickets at
 * `ticketValue`, and whatever the final pool leaves over paid in cash to
 * `remainderPosition`. Satellite 414b178c: 477 / 25 = 19 seats, 2 chips left
 * over to 20th. This reads that frozen plan through fn_ca_satellite_award_plan;
 * it never recomputes it, so the tab and the settlement cannot disagree.
 *
 * WHILE ENTRY IS OPEN (2026-12-09) there is no frozen plan yet, so the hook
 * reads fn_ca_satellite_projected_plan instead: the plan the CURRENT pool would
 * freeze to, computed in the database by the materializer's own formula
 * (fn_ca_satellite_plan_from_pool) from the same frozen economics. It is
 * marked `provisional`, and it is re-read on every committed standings or
 * lifecycle event (a registration, a rebuy, an add-on), never on a timer.
 * Once entry closes the key changes and the frozen plan replaces it.
 */
export interface SatelliteAwardPlan {
  seats: number;
  ticketValue: number;
  sourcePool: number;
  remainderValue: number;
  /** The finishing place the left over pays; null when nothing is left over. */
  remainderPosition: number | null;
  /** True for a projection of the current pool; false for the frozen plan. */
  provisional: boolean;
  /** Pool still needed for one more seat (projection only), else null. */
  nextSeatGap: number | null;
}

export interface SatelliteAwardPlanView {
  plan: SatelliteAwardPlan | null;
  /** True once a read has answered (a plan, or "not frozen yet"). */
  loaded: boolean;
  failed: boolean;
}

const EMPTY: SatelliteAwardPlanView = { plan: null, loaded: false, failed: false };

function parsePlan(raw: unknown, provisional: boolean): SatelliteAwardPlan | null {
  const value = (Array.isArray(raw) ? raw[0] : raw) as Record<string, unknown> | null;
  if (!value || value.ok !== true || value.ready !== true) return null;
  const seats = Number(value.seats);
  const ticketValue = Number(value.ticket_value);
  const sourcePool = Number(value.source_pool);
  const remainderValue = Number(value.remainder_value);
  const position = value.remainder_position == null ? null : Number(value.remainder_position);
  const gap = value.next_seat_gap == null ? null : Number(value.next_seat_gap);
  if (
    !Number.isSafeInteger(seats) ||
    seats < 0 ||
    !Number.isFinite(ticketValue) ||
    !Number.isFinite(sourcePool) ||
    !Number.isFinite(remainderValue) ||
    remainderValue < 0 ||
    (position !== null && !(Number.isSafeInteger(position) && position >= 1)) ||
    (gap !== null && !(Number.isFinite(gap) && gap >= 0))
  )
    return null;
  return {
    seats,
    ticketValue,
    sourcePool,
    remainderValue,
    remainderPosition: remainderValue > 0 ? position : null,
    provisional,
    nextSeatGap: provisional && gap !== null && gap > 0 ? gap : null,
  };
}

/** Pure parse of the frozen plan RPC answer; exported for the regression test. */
export function parseSatelliteAwardPlan(raw: unknown): SatelliteAwardPlan | null {
  return parsePlan(raw, false);
}

/**
 * Pure parse of the projection. After entry closes the database answers
 * `provisional: false` from the receipt's final pool; only an explicit false
 * drops the label, so an answer missing the flag is never shown as final.
 */
export function parseSatelliteProjectedPlan(raw: unknown): SatelliteAwardPlan | null {
  const value = (Array.isArray(raw) ? raw[0] : raw) as Record<string, unknown> | null;
  return parsePlan(raw, !(value && value.provisional === false));
}

/**
 * The plan for one satellite: the frozen one once `entryOpen` is false, the
 * projection of the current pool while it is true. One read in flight plus one
 * trailing re-read per standings event; a refresh that fails keeps the last
 * plan read, and only a first read that fails says so.
 */
export function useSatelliteAwardPlan(
  tournamentId: string | null | undefined,
  enabled: boolean,
  entryOpen = false
): SatelliteAwardPlanView {
  const [owned, setOwned] = useState<{ key: string | null; view: SatelliteAwardPlanView }>({
    key: null,
    view: EMPTY,
  });
  // The plan is read by signed-in players only (neither function is granted
  // to guests); a guest keeps the advertised count.
  const signedIn = Boolean(readLocalSession()?.userId);
  const key =
    tournamentId && enabled && signedIn ? `${tournamentId}|${entryOpen ? 'open' : 'frozen'}` : null;
  useEffect(() => {
    if (!key || !tournamentId) return;
    const live = entryOpen;
    let retired = false;
    let inFlight = false;
    let again = false;
    let active: AbortController | null = null;
    const load = async () => {
      if (retired) return;
      if (inFlight) {
        again = true;
        return;
      }
      inFlight = true;
      const controller = new AbortController();
      active = controller;
      try {
        const { data, error } = await runWithRequestDeadline(
          (signal) =>
            supabase
              .rpc(live ? 'fn_ca_satellite_projected_plan' : 'fn_ca_satellite_award_plan', {
                p_tournament_id: tournamentId,
              })
              .abortSignal(signal),
          { signal: controller.signal }
        );
        if (retired) return;
        if (error) throw error;
        const plan = live ? parseSatelliteProjectedPlan(data) : parseSatelliteAwardPlan(data);
        setOwned({ key, view: { plan, loaded: true, failed: false } });
      } catch (e) {
        if (retired) return;
        setOwned((prev) =>
          prev.key === key && prev.view.loaded && !prev.view.failed
            ? prev
            : { key, view: { plan: null, loaded: true, failed: true } }
        );
        reportError(e, 'RewardsTab.satellite_award_plan_load_failed', {
          tournamentId,
          projected: live,
        });
      } finally {
        if (active === controller) active = null;
        inFlight = false;
        if (!retired && again) {
          again = false;
          void load();
        }
      }
    };
    // Only a projection moves; the frozen plan is read once.
    const unsubscribe = live ? subscribeTournamentStandings(tournamentId, () => void load()) : null;
    void load();
    return () => {
      retired = true;
      active?.abort();
      unsubscribe?.();
    };
    // `key` carries tournamentId and entryOpen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return owned.key === key && key ? owned.view : EMPTY;
}

/** The tournament row fields the plan's phase is read from. */
export interface SatellitePlanSubject {
  format_contract?: unknown;
  id?: string | null;
  status?: string | null;
  prize_pool_finalized?: boolean | null;
  variant?: string | null;
  tournament_type?: string | null;
  satellite_target_id?: string | null;
  satellite_target?: string | null;
}

export { isSatelliteEvent as isSatelliteSubject };

/**
 * The same plan for a screen that holds only the tournament row (lobby panel,
 * Details tab, arena tournaments page, table HUD): the projection while entry
 * is open, the frozen plan once the pool is finalized, nothing before the
 * event starts or for a cancelled one. Rewards uses the same rule.
 */
export function useSatellitePlanFor(
  t: SatellitePlanSubject | null | undefined
): SatelliteAwardPlanView {
  const status = String(t?.status ?? '').toUpperCase();
  const finalized = t?.prize_pool_finalized === true;
  const complete = status === 'COMPLETED';
  const enabled =
    isSatelliteEvent(t) &&
    status !== 'CANCELLED' &&
    (status === 'RUNNING' || finalized || complete);
  return useSatelliteAwardPlan(t?.id, enabled, !finalized && !complete);
}

/**
 * ONE WORDING FOR A SATELLITE'S PLAN ON EVERY SCREEN (2026-12-09).
 *
 * Rewards, the lobby panel, the Details tab, the arena tournaments page and
 * the table HUD all print the same plan (frozen, or the provisional projection
 * of the current pool) through these pure functions, so no screen can say the
 * seat count is set "when the event ends" while another prints 19. Amounts
 * are formatted by the caller's own unit helper, so a Diamond satellite reads
 * Diamonds. Kept in this module (not its own file) so every screen shares one
 * lazy chunk: a separate chunk lengthened the entry's preload map past the
 * first-paint budget (2026-12-09).
 */
export type UnitFormatter = (n: number) => string;

/**
 * A plan amount at its event's unit: chips keep their cents (a 10.50 left
 * over is "10.50", never "11"), and a Diamond event prints whole Diamonds
 * through formatPrizeAtUnit, the same rule every Diamond prize uses.
 */
export function satellitePlanMoney(unitCents: number): UnitFormatter {
  return normalizeUnitCents(unitCents) === CHIP_UNIT_CENTS
    ? (n) => exactChips(n)
    : (n) => formatPrizeAtUnit(n, unitCents);
}

function ordinalOf(n: number): string {
  const mod100 = n % 100;
  const last: Record<number, string> = { 1: 'st', 2: 'nd', 3: 'rd' };
  const suffix = mod100 >= 11 && mod100 <= 13 ? 'th' : (last[n % 10] ?? 'th');
  return `${n.toLocaleString()}${suffix}`;
}

const seatWord = (n: number) => (n === 1 ? 'Seat' : 'Seats');

/** "17 Seats At Current Pool" while provisional, "19 Seats Awarded" once frozen. */
export function satelliteSeatsLine(plan: SatelliteAwardPlan): string {
  return `${plan.seats.toLocaleString()} ${seatWord(plan.seats)} ${
    plan.provisional ? 'At Current Pool' : 'Awarded'
  }`;
}

/** The remainder may pay a seat winner or a separate finishing place. */
export function satelliteLeftOverPlace(plan: SatelliteAwardPlan): number | null {
  return plan.remainderValue > 0 && plan.remainderPosition !== null ? plan.remainderPosition : null;
}

/** "Left Over 10.50 To 18th Place", or null when nothing is left over. */
export function satelliteLeftOverLine(plan: SatelliteAwardPlan, fmt: UnitFormatter): string | null {
  const place = satelliteLeftOverPlace(plan);
  if (place === null) return null;
  const leftOver = `Left Over ${fmt(plan.remainderValue)}`;
  return place <= plan.seats
    ? `${leftOver} Added To The ${ordinalOf(place)} Place Seat`
    : `${leftOver} To ${ordinalOf(place)} Place`;
}

export function satelliteSeatAndRemainder(plan: SatelliteAwardPlan, fmt: UnitFormatter): string {
  return `Seat (${fmt(plan.ticketValue)}) + Left Over ${fmt(plan.remainderValue)}`;
}

/** "14.50 More In The Pool Adds Another Seat" while entry is open. */
export function satelliteNextSeatLine(plan: SatelliteAwardPlan, fmt: UnitFormatter): string | null {
  return plan.provisional && plan.nextSeatGap !== null && plan.nextSeatGap > 0
    ? `${fmt(plan.nextSeatGap)} More In The Pool Adds Another Seat`
    : null;
}

/** "19 Seats · 3 Off The Seats", or "19 Seats · In The Seats" at or inside the seats. */
export function satelliteBubbleLine(plan: SatelliteAwardPlan, playersRemaining: number): string {
  const off = Math.max(0, Math.floor(playersRemaining) - plan.seats);
  return `${plan.seats.toLocaleString()} ${seatWord(plan.seats)} · ${
    off > 0 ? `${off.toLocaleString()} Off The Seats` : 'In The Seats'
  }`;
}

/**
 * What busting on the next hand pays, from the FROZEN plan only: the place a
 * live player busts into is the number of players still in. A provisional
 * projection prices nothing, because the pool can still move.
 */
export function satelliteBustNowLabel(
  plan: SatelliteAwardPlan | null,
  playersRemaining: number,
  fmt: UnitFormatter
): string | null {
  if (!plan || plan.provisional) return null;
  const place = Math.floor(playersRemaining);
  if (!(place >= 1)) return null;
  if (satelliteLeftOverPlace(plan) === place) {
    if (place <= plan.seats) {
      return `${satelliteSeatAndRemainder(plan, fmt)} (${fmt(plan.ticketValue + plan.remainderValue)} Total)`;
    }
    return `Left Over ${fmt(plan.remainderValue)}`;
  }
  return place <= plan.seats ? 'Seat' : 'Nothing';
}
