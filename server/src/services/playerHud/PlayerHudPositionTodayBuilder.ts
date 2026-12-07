/**
 * THE SMARTER HUD: BY POSITION AND TODAY, AS THE PACKET PRINTS THEM (2026-12-06, wave 3 lane D). Pure: no I/O, no
 * store, no clock of its own. It turns the raw counts of PlayerHudPositionToday.ts into the packet's optional
 * `byPosition` rows and `today` block (PlayerHudContract.ts).
 *
 * ONE RULE FOR EVERY SEAT. Every rate is the RAW rate under the builder's minimum-sample rule
 * (PlayerHudBuilder.buildPlayerHudCountStat with no prior: null below PLAYER_HUD_RAW_RATE_MIN_N opportunities, n
 * still sent). A position split and one day are a player's own small samples; shrinking them toward the population
 * would print the population, not him. The packet carries the compact PlayerHudRate (pct, n) only.
 *
 * THE SHARED SAMPLE BANDS (docs/player-hud wave 3 contract): nothing sent here carries a hand count above 500 or an
 * opportunity count above 200, for any seat. The rate is worked out from the full sample first; only the printed
 * count is capped. The client prints a value at the cap as "500+" / "200+".
 *
 * WHAT IS LEFT OUT. `byPosition` is absent when no position has an opportunity yet; `today` is always present once
 * the today profile is loaded (no hand today prints as zero hands).
 */
import { buildPlayerHudCountStat } from './PlayerHudBuilder.js';
import type { PlayerHudPositionRow, PlayerHudRate, PlayerHudToday } from './PlayerHudContract.js';
import type { PlayerHudCountRow } from './PlayerHudFormatCounters.js';
import { PLAYER_HUD_POSITIONS, type PlayerHudTodayRows } from './PlayerHudPositionToday.js';

/** the shared sample bands (the same values as the wave 3 contract's PLAYER_HUD_*_SHOWN_CAP) */
export const PLAYER_HUD_POSITION_TODAY_HANDS_CAP = 500;
export const PLAYER_HUD_POSITION_TODAY_SAMPLE_CAP = 200;

const capHands = (n: number): number =>
  Math.min(PLAYER_HUD_POSITION_TODAY_HANDS_CAP, Math.max(0, Math.round(Number(n) || 0)));

/** A raw-count rate with its printed n capped (its rate is from the full sample). */
function rate(row: PlayerHudCountRow | undefined): PlayerHudRate {
  const s = buildPlayerHudCountStat('rate', 'rate', row?.n ?? 0, row?.hits ?? 0, {});
  return { pct: s.pct, n: Math.min(PLAYER_HUD_POSITION_TODAY_SAMPLE_CAP, s.n) };
}

const byId = (rows: readonly PlayerHudCountRow[] | null | undefined) => {
  const out = new Map<string, PlayerHudCountRow>();
  if (Array.isArray(rows))
    for (const r of rows)
      if (r && typeof r.id === 'string' && Number.isFinite(r.n) && Number.isFinite(r.hits))
        out.set(r.id, r);
  return out;
};

/** The six position rows; null when there are no rows or no position has had an opportunity. */
export function buildPlayerHudPositionRows(
  rows: readonly PlayerHudCountRow[] | null | undefined
): PlayerHudPositionRow[] | null {
  const m = byId(rows);
  let seen = 0;
  for (const r of m.values()) seen += Math.max(0, r.n);
  if (!(seen > 0)) return null;
  return PLAYER_HUD_POSITIONS.map((pos) => ({
    id: pos,
    vpip: rate(m.get(`vpip@${pos}`)),
    pfr: rate(m.get(`pfr@${pos}`)),
    threeBet: rate(m.get(`threeBet@${pos}`)),
  }));
}

/** The today block; null when the today profile is not loaded. */
export function buildPlayerHudToday(
  today: PlayerHudTodayRows | null | undefined,
  day: string
): PlayerHudToday | null {
  if (!today) return null;
  const m = byId(today.rows);
  return {
    day,
    hands: capHands(today.hands),
    vpip: rate(m.get('vpip')),
    pfr: rate(m.get('pfr')),
    threeBet: rate(m.get('threeBet')),
    wtsd: rate(m.get('wtsd')),
  };
}
