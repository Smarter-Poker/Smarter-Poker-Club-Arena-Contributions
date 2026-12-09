import { isSatelliteEvent } from '../../../../server/src/tournament/isSatelliteEvent';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase } from '../../../lib/supabase';
import { reportError } from '../../../utils/errorReporter';
import { runWithRequestDeadline } from '../../../utils/requestDeadline';
import {
  recordedSatelliteAward,
  type RecordedSatelliteAward,
  type SatellitePayoutEvidence,
} from './satelliteAwardEvidence';

export interface SatelliteAwardView {
  ready: boolean;
  failed: boolean;
  awardFor: (userId: string, amount: unknown, position?: number | null) => RecordedSatelliteAward;
}
interface AwardEvent {
  id?: string;
  status?: unknown;
  variant?: unknown;
  tournament_type?: unknown;
  satellite_target_id?: unknown;
  satellite_target?: unknown;
}

/** One page-owned read shared by every results tab. Direct tab mounts can read independently. */
export function useSatelliteAwards(
  tournament: AwardEvent | null | undefined,
  entries: readonly { prize?: unknown }[],
  provided?: SatelliteAwardView,
  viewerId?: string | null
): SatelliteAwardView {
  const id = tournament?.id ?? null;
  const scopeKey = JSON.stringify([id, viewerId ?? null]);
  const target = tournament?.satellite_target_id ?? tournament?.satellite_target;
  const enabled =
    String(tournament?.status).toUpperCase() === 'COMPLETED' &&
    isSatelliteEvent(tournament) &&
    entries.some((e) => Number(e.prize) > 0);
  const [owned, setOwned] = useState<{
    id: string | null;
    scopeKey: string | null;
    rows: SatellitePayoutEvidence[];
    ready: boolean;
    failed: boolean;
  }>({ id: null, scopeKey: null, rows: [], ready: false, failed: false });
  useEffect(() => {
    if (provided !== undefined || !id || !enabled) return;
    let retired = false;
    const controller = new AbortController();
    setOwned({ id, scopeKey, rows: [], ready: false, failed: false });
    void (async () => {
      try {
        const rows: SatellitePayoutEvidence[] = [];
        let cursor: string | null = null;
        let complete = false;
        for (let page = 0; page < 100; page++) {
          if (retired) return;
          let query = supabase
            .from('tournament_payouts')
            .select('id,tournament_id,user_id,position,source,amount,recorded_by,metadata')
            .eq('tournament_id', id)
            .in('source', ['satellite_seat', 'satellite_ticket', 'satellite_remainder'])
            .order('id', { ascending: true })
            .limit(1000);
          if (cursor !== null) query = query.gt('id', cursor);
          const { data, error } = await runWithRequestDeadline(
            (signal) => query.abortSignal(signal),
            { signal: controller.signal }
          );
          if (retired) return;
          if (error) throw error;
          if (!Array.isArray(data)) throw new Error('Satellite award response is not an array');
          for (const row of data) {
            if (typeof row?.id !== 'string' || !row.id || (cursor !== null && row.id <= cursor))
              throw new Error('Satellite award cursor did not advance');
            cursor = row.id;
            rows.push(row as SatellitePayoutEvidence);
          }
          if (data.length < 1000) {
            complete = true;
            break;
          }
        }
        if (!complete) throw new Error('Satellite award read exceeded the complete-read limit');
        if (!retired) setOwned({ id, scopeKey, rows, ready: true, failed: false });
      } catch (error) {
        if (retired) return;
        reportError(error, 'TournamentDetails.satellite_award_types');
        setOwned({ id, scopeKey, rows: [], ready: true, failed: true });
      }
    })();
    return () => {
      retired = true;
      controller.abort();
    };
  }, [id, scopeKey, enabled, provided]);
  const byUser = useMemo(() => {
    const map = new Map<string, SatellitePayoutEvidence[]>();
    if (owned.scopeKey === scopeKey)
      for (const row of owned.rows) {
        const list = map.get(row.user_id) ?? [];
        list.push(row);
        map.set(row.user_id, list);
      }
    return map;
  }, [scopeKey, owned]);
  const awardFor = useCallback(
    (userId: string, amount: unknown, position?: number | null) =>
      recordedSatelliteAward(byUser.get(userId) ?? [], id ?? '', target, userId, amount, position),
    [byUser, id, target]
  );
  const view = useMemo(
    () => ({
      ready: owned.scopeKey === scopeKey && owned.ready,
      failed: owned.scopeKey === scopeKey && owned.failed,
      awardFor,
    }),
    [scopeKey, owned, awardFor]
  );
  return provided ?? view;
}

function componentLabel(
  kind: RecordedSatelliteAward['kind'],
  value: string,
  unitSuffix: string
): string {
  const display = value + unitSuffix;
  switch (kind) {
    case 'seat':
      return `Registered Seat (${display})`;
    case 'ticket':
      return `1 Ticket (${display})`;
    case 'remainder':
      return `Left Over ${display}`;
    case 'cash':
      return unitSuffix ? display : `Cash ${value}`;
    case 'unknown':
      return `Value ${display}`;
  }
}

export function satelliteAwardLabel(
  award: RecordedSatelliteAward,
  standing: number,
  format: (value: number) => string,
  unitSuffix: string
): string {
  if (award.kind === 'unknown') return componentLabel('unknown', format(standing), unitSuffix);
  const primary = componentLabel(award.kind, format(award.amount), unitSuffix);
  return award.remainderAmount > 0
    ? primary + ' + ' + componentLabel('remainder', format(award.remainderAmount), unitSuffix)
    : primary;
}

export function satelliteAwardNotice(
  view: SatelliteAwardView,
  entries: readonly { user_id: string; prize?: unknown; position?: number | null }[]
): string | null {
  if (!view.ready) return 'Reading Recorded Award Types';
  if (
    view.failed ||
    entries.some(
      (e) => Number(e.prize) > 0 && view.awardFor(e.user_id, e.prize, e.position).kind === 'unknown'
    )
  )
    return 'Award Details Are Unavailable In This View. Recorded Values Are Shown.';
  return null;
}

export function satelliteAwardTotalLabel(
  award: RecordedSatelliteAward,
  prize: number,
  bounty: number,
  format: (value: number) => string,
  unitSuffix: string
): string {
  if (prize <= 0) return componentLabel('cash', format(bounty), unitSuffix);
  if (award.kind === 'unknown')
    return componentLabel('unknown', format(prize + bounty), unitSuffix);
  // The Award column names both receipts. The Total column counts their value once.
  if (award.remainderAmount > 0) return format(prize + bounty) + unitSuffix;
  if (award.kind === 'cash') return componentLabel('cash', format(prize + bounty), unitSuffix);
  const label = satelliteAwardLabel(award, prize, format, unitSuffix);
  return bounty > 0 ? label + ' + ' + componentLabel('cash', format(bounty), unitSuffix) : label;
}
