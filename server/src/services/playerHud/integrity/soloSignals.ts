/**
 * INTEGRITY SIGNALS: ONE ACCOUNT (2026-12-03, lane INTEGRITY-SIGNALS). Owner-approved addition to the Smarter HUD
 * work: a neutral "review" signal for play that is more uniform than chance allows.
 *
 * PURE AND READ-ONLY. Lifetime counts in, signals out. No database, no clock, no random source, no write, no log
 * line. Its one caller is the observe-only integrity feed, through server/src/integrity/PublicCountReview.ts
 * (docs/player-hud/INTEGRITY.md).
 *
 * ONE FORMULA FOR EVERY ACCOUNT. The only input is a map of lifetime counts. There is no input that says what an
 * account is, and none may be added. The result says "review" or it says nothing; it never names a cause.
 *
 * FOR OPERATORS ONLY. The result must never be shown to players, never be placed in a packet a table client
 * receives, and never be used to mark, label or single out a seat. It does not establish how an account is played.
 * It is a reason for a person with the operator role to look, and nothing more.
 *
 * WHAT IT MEASURES. Every player's lifetime profile keeps VPIP and PFR per position (BTN, CO, EP, SB, BB), each a
 * count of [hands dealt there, hands played or raised]. Even a player who plays every position at exactly the same
 * rate shows differences between positions, because each hand is a separate chance event: with 600 hands in a
 * position at 25%, the count wanders by about ten either way. The homogeneity statistic
 *
 *     Q = sum over the five positions of (hits - n * p)^2 / (n * p * (1 - p)),   p = all hits / all hands
 *
 * measures that wander. For independent decisions it follows the chi-square distribution with 4 degrees of freedom
 * when the true rates are equal, and it is LARGER when they differ (nearly every real player: the button is played
 * more than the blinds). A Q far BELOW what chance produces means the five counts sit closer to one common rate
 * than independent decisions could leave them: the pattern of a fixed quota or cycle rather than of decisions.
 *
 * The signal asks for the left tail: P(chi-square(4) <= Q). It is evaluated twice (VPIP, PFR), so each must clear
 * half of the chance bound.
 *
 * THIN SAMPLE. Each of the five positions needs n * p * (1 - p) >= SOLO_THRESHOLDS.minCellVariance (100: at least
 * 400 hands in the position, more when the rate is far from one half). Below it the counts are too coarse for the
 * chi-square curve and the signal says `thin`. A player seen in fewer than five positions is always `thin`.
 */
import { HUD_POSITIONS } from '../../../engine/opponentHud/OpponentHudProfile.js';
import { chiSquare4LowerTail, oneIn, percent } from './tailMath.js';

/** [opportunities, hits] */
export type SoloCount = readonly [number, number];

export const SOLO_THRESHOLDS = Object.freeze({
  /** n * p * (1 - p) every position must reach */
  minCellVariance: 100,
  /** the chance bound for the two statistics together; each must clear chance / 2 */
  chance: 0.001,
});

export type SoloSignalId = 'uniformity.vpipByPosition' | 'uniformity.pfrByPosition';
export type SoloSignalStatus = 'review' | 'quiet' | 'thin';

export interface SoloSignal {
  id: SoloSignalId;
  status: SoloSignalStatus;
  /** 0 unless the status is review; then 0.5 to 1 (how far inside the bound the tail is) */
  score: number;
  /** the counts behind it: per position `<POS>.n` and `<POS>.hits`, plus `n` and `hits` in total */
  counts: Readonly<Record<string, number>>;
  /** the homogeneity statistic Q; null when the sample is thin */
  statistic: number | null;
  /** P(chi-square(4) <= Q); null when the sample is thin */
  chance: number | null;
  /** plain English, one or two sentences */
  reason: string;
}

export interface SoloSignalResult {
  signals: SoloSignal[];
  /** at least one signal says review */
  review: boolean;
  /** the strongest review score, 0 when none */
  score: number;
}

const GROUPS: ReadonlyArray<{ id: SoloSignalId; stat: string; title: string }> = [
  { id: 'uniformity.vpipByPosition', stat: 'pf.vpip', title: 'VPIP' },
  { id: 'uniformity.pfrByPosition', stat: 'pf.pfr', title: 'PFR' },
];

function count(x: SoloCount | null | undefined): [number, number] | null {
  if (!Array.isArray(x) || x.length !== 2) return null;
  const [n, hits] = x as readonly [number, number];
  if (!Number.isInteger(n) || !Number.isInteger(hits) || n < 0 || hits < 0 || hits > n) return null;
  return [n, hits];
}

function uniformity(
  group: (typeof GROUPS)[number],
  life: Readonly<Record<string, SoloCount>>
): SoloSignal {
  const t = SOLO_THRESHOLDS;
  const counts: Record<string, number> = {};
  const cells: Array<[number, number]> = [];
  let total = 0;
  let hits = 0;
  for (const position of HUD_POSITIONS) {
    const c = count(life[`${group.stat}@${position}`]);
    if (!c) continue;
    counts[`${position}.n`] = c[0];
    counts[`${position}.hits`] = c[1];
    cells.push(c);
    total += c[0];
    hits += c[1];
  }
  counts.n = total;
  counts.hits = hits;
  const thin = (reason: string): SoloSignal => ({
    id: group.id,
    status: 'thin',
    score: 0,
    counts,
    statistic: null,
    chance: null,
    reason,
  });
  if (cells.length < HUD_POSITIONS.length)
    return thin(
      `Thin sample: ${group.title} counts exist for ${cells.length} of the ${HUD_POSITIONS.length} positions.`
    );
  const p = total > 0 ? hits / total : 0;
  const spread = p * (1 - p);
  const smallest = Math.min(...cells.map((c) => c[0]));
  if (!(smallest * spread >= t.minCellVariance))
    return thin(
      `Thin sample: the least-played position has ${smallest.toLocaleString('en-US')} hands at an overall ${group.title} of ${percent(hits, total)}; too few to tell a real pattern from chance.`
    );
  let q = 0;
  for (const [n, h] of cells) q += (h - n * p) ** 2 / (n * spread);
  const chance = chiSquare4LowerTail(q);
  const bound = t.chance / GROUPS.length;
  const review = chance <= bound;
  const rates = cells.map((c) => percent(c[1], c[0])).join(', ');
  const said = `${group.title} is ${rates} across ${HUD_POSITIONS.join(', ')} over ${total.toLocaleString('en-US')} hands.`;
  return {
    id: group.id,
    status: review ? 'review' : 'quiet',
    score: review ? Math.min(1, 1 - chance / (2 * bound)) : 0,
    counts,
    statistic: q,
    chance,
    reason: review
      ? `${said} Chance alone would leave the five positions this alike ${oneIn(chance)}, even for a player who plays every position the same way. Review only: this does not establish how the account is played.`
      : `${said} The positions differ at least as much as chance alone produces.`,
  };
}

/**
 * The review signals for one account, from the `life` map of its lifetime public profile (statistic id to
 * [opportunities, hits]). Pure: the same counts always give the same result, whoever they belong to.
 */
export function evaluateSoloSignals(life: Readonly<Record<string, SoloCount>>): SoloSignalResult {
  const signals = GROUPS.map((g) => uniformity(g, life ?? {}));
  const reviews = signals.filter((s) => s.status === 'review');
  return {
    signals,
    review: reviews.length > 0,
    score: reviews.reduce((max, s) => Math.max(max, s.score), 0),
  };
}
