/**
 * THE SMARTER HUD COLOUR RANGES (2026-12-05).
 *
 * Owner list: colour each main statistic by range (tight, normal, loose and so on), safe for colour-blind
 * players, with colour never the only signal. ONE shared table below decides the colour of a number on the
 * seat plate and in the player sheet. The colour of a number is decided from two inputs only: the rate and
 * the chances behind it. Nothing else about the seat is read, so the same rate and sample colour the same
 * way on every seat (one formula for every seat, HUD contract rule 2).
 *
 *   rate below `low`             band 'low'   (blue, a triangle pointing down, the first word)
 *   rate from `low` to `high`    band 'mid'   (silver, a diamond, the middle word)
 *   rate above `high`            band 'high'  (orange, a triangle pointing up, the last word)
 *   fewer than `minN` chances    no band: the number prints in plain ink with no mark and no word
 *
 * A statistic this table does not list keeps the engine's own tone (judged against players of the same
 * game), under the same rule that a thin sample prints neutral (HUD_RANGE_DEFAULT_MIN_N).
 *
 * Blue against orange stays apart under deuteranopia, protanopia and tritanopia, and the two ends also
 * differ in brightness from the silver middle; each band also carries its own shape, weight and word
 * (PlayerHud.css), so colour is never the only signal. Rates only, never advice (contract rule 3): a word
 * says what the player has done, never what to do about it.
 */
import type { PlayerHudStat, PlayerHudTone } from './playerHudTypes';

export interface HudStatRange {
  /** below this rate (percent) the band is 'low' */
  low: number;
  /** above this rate (percent) the band is 'high' */
  high: number;
  /** fewer chances than this and the number is neutral */
  minN: number;
  /** the word for each band, low / mid / high */
  words: readonly [string, string, string];
}

/** The chances a statistic outside the table needs before it is coloured at all. */
export const HUD_RANGE_DEFAULT_MIN_N = 20;

/**
 * THE ONE TABLE. Ranges are the common six-max and full-ring reference bands for each rate; `minN` is where
 * a rate of that kind has stopped moving by whole bands from hand to hand.
 */
export const HUD_STAT_RANGES: Readonly<Record<string, HudStatRange>> = {
  vpip: { low: 18, high: 32, minN: 30, words: ['Tight', 'Normal', 'Loose'] },
  pfr: { low: 12, high: 24, minN: 30, words: ['Passive', 'Normal', 'Aggressive'] },
  threeBet: { low: 4, high: 10, minN: 25, words: ['Rarely', 'Normal', 'Often'] },
  foldTo3Bet: { low: 45, high: 65, minN: 15, words: ['Sticky', 'Normal', 'Folds Often'] },
  cbetFlop: { low: 45, high: 75, minN: 15, words: ['Rarely', 'Normal', 'Often'] },
  foldToCbetFlop: { low: 35, high: 60, minN: 15, words: ['Sticky', 'Normal', 'Folds Often'] },
  wtsd: { low: 22, high: 34, minN: 20, words: ['Rarely', 'Normal', 'Often'] },
};

/** The words for a statistic outside the table (the engine's tone against the field). */
const FIELD_WORDS: Readonly<Record<PlayerHudTone, string>> = {
  low: 'Low',
  mid: 'Typical',
  high: 'High',
};

export interface HudBand {
  /** null: neutral (no rate, or a thin sample) */
  tone: PlayerHudTone | null;
  /** the band's word, '' when neutral */
  word: string;
  /** true when the band came from HUD_STAT_RANGES, false when from the engine's tone */
  ranged: boolean;
}

const NEUTRAL: HudBand = { tone: null, word: '', ranged: false };

/** The band of a rate, from its value and its chances alone. */
export function hudStatBand(stat: Pick<PlayerHudStat, 'id' | 'pct' | 'n' | 'tone'>): HudBand {
  const { pct } = stat;
  if (typeof pct !== 'number' || !Number.isFinite(pct)) return NEUTRAL;
  const n = typeof stat.n === 'number' && Number.isFinite(stat.n) ? stat.n : 0;
  const range = HUD_STAT_RANGES[stat.id];
  if (range) {
    if (n < range.minN) return { ...NEUTRAL, ranged: true };
    const tone: PlayerHudTone = pct < range.low ? 'low' : pct > range.high ? 'high' : 'mid';
    const word = range.words[tone === 'low' ? 0 : tone === 'mid' ? 1 : 2];
    return { tone, word, ranged: true };
  }
  if (n < HUD_RANGE_DEFAULT_MIN_N || !stat.tone) return NEUTRAL;
  return { tone: stat.tone, word: FIELD_WORDS[stat.tone], ranged: false };
}
