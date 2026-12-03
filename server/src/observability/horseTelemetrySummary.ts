/**
 * Pure read-only operator telemetry summaries for `/health` (Wave H).
 *
 * Does NOT touch Horse decision logic, pinned source bindings, or the
 * HorseUpgradeActivationManifest digest. Classifies existing counters and
 * manifest authorities so operators can immediately distinguish:
 *  - expected pinned Horse strategy discipline rules vs commit-stage wager clamps
 *  - intentionally unselected dark-feature gates (`reason: 'unselected'`) vs
 *    unexpected authority refusals
 */

export const COMMIT_WAGER_CLAMP_REASONS: ReadonlySet<string> = new Set([
  'above_max_bet',
  'below_min_bet',
  'above_max_raise',
  'below_min_raise',
  'all_in_to_max_raise',
  'all_in_to_max_bet',
  'pot_limit_cap',
  'chip_unit_snap',
  'commit_wager_rules',
  'fixed_limit_capped_street',
]);

export const STRATEGY_DISCIPLINE_CLAMP_REASONS: ReadonlySet<string> = new Set([
  'v58_plo6_river_fold',
  'v58_plo6_river_raise_to_call',
  'v59_plo6_river_unpaired_fold',
  'v59_plo6_river_unpaired_raise_to_call',
  'plo_paired_board_fold',
  'v81_omaha_big_bet_call_fold',
  'v84_omaha_river_reraise_call_fold',
  'v87_deep_dive_discipline',
  'holdem_dominated_3bet_fold',
  'holdem_premium_preflop_raise',
  'holdem_no_four_bet_bluff',
  'holdem_four_bettor_continues',
  'holdem_premium_flat_deep_three_bet',
  'holdem_premium_postflop_bet',
]);

export interface HorseActionClampedSummary {
  total: number;
  strategyDiscipline: number;
  commitWagerNormalization: number;
  aboveMaxRaise: number;
  other: number;
}

export function summarizeHorseActionClamped(
  bucket:
    | {
        total: number;
        series: ReadonlyArray<{ reason: string; value: number }>;
      }
    | null
    | undefined
): HorseActionClampedSummary {
  if (!bucket || !Array.isArray(bucket.series)) {
    return {
      total: 0,
      strategyDiscipline: 0,
      commitWagerNormalization: 0,
      aboveMaxRaise: 0,
      other: 0,
    };
  }
  let strategyDiscipline = 0;
  let commitWagerNormalization = 0;
  let aboveMaxRaise = 0;
  let other = 0;
  for (const row of bucket.series) {
    const v = Number.isFinite(row.value) && row.value > 0 ? row.value : 0;
    if (v === 0) continue;
    if (row.reason === 'above_max_raise') aboveMaxRaise += v;
    if (STRATEGY_DISCIPLINE_CLAMP_REASONS.has(row.reason)) {
      strategyDiscipline += v;
    } else if (COMMIT_WAGER_CLAMP_REASONS.has(row.reason)) {
      commitWagerNormalization += v;
    } else {
      other += v;
    }
  }
  return {
    total: strategyDiscipline + commitWagerNormalization + other,
    strategyDiscipline,
    commitWagerNormalization,
    aboveMaxRaise,
    other,
  };
}

export const INTENTIONALLY_OFF_REASONS: ReadonlySet<string> = new Set([
  'intentionally_off',
  'caller_off',
  'disabled',
]);

export interface HorseAuthoritySummary {
  admittedCount: number;
  intentionallyUnselectedCount: number;
  intentionallyOffCount: number;
  unexpectedRefusalCount: number;
  intentionallyUnselected: string[];
  unexpectedRefusals: Array<{ authority: string; reason: string | null }>;
}

function walkAuthorities(node: unknown, prefix: string, out: HorseAuthoritySummary): void {
  if (!node || typeof node !== 'object') return;
  const rec = node as Record<string, unknown>;
  if (typeof rec.status === 'string') {
    if (rec.status === 'admitted') {
      out.admittedCount++;
    } else if (rec.status === 'refused') {
      const reason = typeof rec.reason === 'string' && rec.reason.length > 0 ? rec.reason : null;
      if (reason === 'unselected') {
        out.intentionallyUnselectedCount++;
        out.intentionallyUnselected.push(prefix);
      } else if (reason !== null && INTENTIONALLY_OFF_REASONS.has(reason)) {
        out.intentionallyOffCount++;
      } else {
        out.unexpectedRefusalCount++;
        out.unexpectedRefusals.push({ authority: prefix, reason });
      }
    }
    return;
  }
  for (const [key, value] of Object.entries(rec)) {
    walkAuthorities(value, prefix ? `${prefix}.${key}` : key, out);
  }
}

export function summarizeHorseUpgradeAuthorities(
  manifest: { authorities?: Record<string, unknown> } | null | undefined
): HorseAuthoritySummary {
  const summary: HorseAuthoritySummary = {
    admittedCount: 0,
    intentionallyUnselectedCount: 0,
    intentionallyOffCount: 0,
    unexpectedRefusalCount: 0,
    intentionallyUnselected: [],
    unexpectedRefusals: [],
  };
  if (manifest?.authorities) {
    walkAuthorities(manifest.authorities, '', summary);
  }
  return summary;
}
