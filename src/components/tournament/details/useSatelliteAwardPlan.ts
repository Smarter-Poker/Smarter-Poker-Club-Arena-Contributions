import { useEffect, useState } from 'react';
import { supabase } from '../../../lib/supabase';
import { reportError } from '../../../utils/errorReporter';
import { runWithRequestDeadline } from '../../../utils/requestDeadline';
import { readLocalSession } from '../../../lib/authUtils';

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
 */
export interface SatelliteAwardPlan {
  seats: number;
  ticketValue: number;
  sourcePool: number;
  remainderValue: number;
  /** The finishing place the left over pays; null when nothing is left over. */
  remainderPosition: number | null;
}

export interface SatelliteAwardPlanView {
  plan: SatelliteAwardPlan | null;
  /** True once a read has answered (a plan, or "not frozen yet"). */
  loaded: boolean;
  failed: boolean;
}

const EMPTY: SatelliteAwardPlanView = { plan: null, loaded: false, failed: false };

/** Pure parse of the RPC answer; exported for the regression test. */
export function parseSatelliteAwardPlan(raw: unknown): SatelliteAwardPlan | null {
  const value = (Array.isArray(raw) ? raw[0] : raw) as Record<string, unknown> | null;
  if (!value || value.ok !== true || value.ready !== true) return null;
  const seats = Number(value.seats);
  const ticketValue = Number(value.ticket_value);
  const sourcePool = Number(value.source_pool);
  const remainderValue = Number(value.remainder_value);
  const position = value.remainder_position == null ? null : Number(value.remainder_position);
  if (
    !Number.isSafeInteger(seats) ||
    seats < 0 ||
    !Number.isFinite(ticketValue) ||
    !Number.isFinite(sourcePool) ||
    !Number.isFinite(remainderValue) ||
    remainderValue < 0 ||
    (position !== null && !(Number.isSafeInteger(position) && position >= 1))
  )
    return null;
  return {
    seats,
    ticketValue,
    sourcePool,
    remainderValue,
    remainderPosition: remainderValue > 0 ? position : null,
  };
}

/**
 * Reads the frozen plan once the pool is final. The plan never changes after
 * that, so one answer per (tournament, finalized) is the whole job; a read that
 * fails says so instead of printing a guess.
 */
export function useSatelliteAwardPlan(
  tournamentId: string | null | undefined,
  enabled: boolean
): SatelliteAwardPlanView {
  const [owned, setOwned] = useState<{ key: string | null; view: SatelliteAwardPlanView }>({
    key: null,
    view: EMPTY,
  });
  // The plan is read by signed-in players only (fn_ca_satellite_award_plan is
  // not granted to guests); a guest keeps the advertised count.
  const signedIn = Boolean(readLocalSession()?.userId);
  const key = tournamentId && enabled && signedIn ? tournamentId : null;
  useEffect(() => {
    if (!key) return;
    let retired = false;
    const controller = new AbortController();
    void (async () => {
      try {
        const { data, error } = await runWithRequestDeadline(
          (signal) =>
            supabase
              .rpc('fn_ca_satellite_award_plan', { p_tournament_id: key })
              .abortSignal(signal),
          { signal: controller.signal }
        );
        if (retired) return;
        if (error) throw error;
        setOwned({
          key,
          view: { plan: parseSatelliteAwardPlan(data), loaded: true, failed: false },
        });
      } catch (e) {
        if (retired) return;
        setOwned({ key, view: { plan: null, loaded: true, failed: true } });
        reportError(e, 'RewardsTab.satellite_award_plan_load_failed', { tournamentId: key });
      }
    })();
    return () => {
      retired = true;
      controller.abort();
    };
  }, [key]);
  return owned.key === key && key ? owned.view : EMPTY;
}
