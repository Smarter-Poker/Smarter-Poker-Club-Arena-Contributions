/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  MTT QUICK TEMPLATES & BLIND STRUCTURE HELPERS — pure data & pure transforms
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Eight industry-standard Club Arena MTT quick templates plus pure TD helpers
 * for Big Blind Ante conversion, smooth TDA level extension, duration scaling,
 * and structure analytics.
 *
 * Invariants enforced across every template:
 * - Level 1 opens at 25/50 via `mttAndSngOpeningBlinds`
 * - Zero custom break rows via `newTournamentPlayingLevels`
 * - At least 20 strictly monotonic playing levels with whole-chip blinds/antes
 */

import {
  mttAndSngOpeningBlinds,
  newTournamentPlayingLevels,
  type BlindLevel,
} from './blindStructures';
import type { TournamentGameVariant } from './tournamentVariants';
import type { MttCreationProfileId } from '../../server/src/tournament/mttCreationProfiles';

export type MttQuickTemplateId =
  | 'daily-deepstack'
  | 'nightly-turbo'
  | 'hyper-turbo'
  | 'weekend-major'
  | 'bounty-hunter'
  | 'progressive-ko'
  | 'mystery-bounty'
  | 'plo-deepstack';

export type MttQuickTemplateBlindRamp = 'standard' | 'slow' | 'turbo' | 'hyper_turbo';

export type MttQuickTemplateEntryRules = 'freezeout' | 'rebuy' | 'reentry' | 'free_buy';

export type MttQuickTemplatePrizeStyle =
  | 'regular'
  | 'bounty'
  | 'progressive_bounty'
  | 'mystery_bounty';

export type MttQuickTemplateFormat =
  | 'mtt_freezeout'
  | 'mtt_reentry'
  | 'bounty'
  | 'progressive_bounty'
  | 'mystery_bounty';

export type MttQuickTemplateCategory = 'Deepstack' | 'Turbo' | 'Bounty' | 'Omaha';

export interface MttQuickTemplate {
  readonly id: MttQuickTemplateId;
  readonly name: string;
  readonly subtitle: string;
  readonly category: MttQuickTemplateCategory;
  readonly profileId: MttCreationProfileId;
  readonly blindRamp: MttQuickTemplateBlindRamp;
  readonly gameVariant: TournamentGameVariant;
  readonly entryRules: MttQuickTemplateEntryRules;
  readonly prizeStyle: MttQuickTemplatePrizeStyle;
  readonly format: MttQuickTemplateFormat;
  readonly startingChips: number;
  readonly startingDepthBB: number;
  readonly levelMinutes: number;
  readonly lateRegLevels: number;
  readonly useBba: boolean;
  readonly synchronizedBreaks: boolean;
  readonly defaultBuyIn: number;
  readonly payoutPercent: number;
  readonly levels: readonly BlindLevel[];
}

export interface PlayingStructureAnalysis {
  readonly playLevels: number;
  readonly totalMinutes: number;
  readonly estimatedDuration: string;
  readonly startingBBs: number;
  readonly finalBBs: number;
  readonly avgJumpPct: number;
  readonly isBba: boolean;
}

// ═══════════════════════════════════════════════════════════════════════════════
// TDA STEP CYCLES
// ═══════════════════════════════════════════════════════════════════════════════

const OPENING_BIG_BLIND = 50;
const MIN_LEVEL_MINUTES = 1;
const MAX_LEVEL_MINUTES = 60;

/**
 * Standard TDA big-blind mantissas within a decade. Every value >= 50 is an
 * even integer so `Math.trunc(bb / 2)` is always an exact whole small blind.
 */
const TDA_RAMP_MANTISSAS: Record<MttQuickTemplateBlindRamp, readonly number[]> = {
  slow: [10, 12, 15, 20, 25, 30, 40, 50, 60, 80],
  standard: [10, 15, 20, 30, 40, 50, 60, 80],
  turbo: [10, 15, 25, 40, 60],
  hyper_turbo: [10, 20, 30, 50],
};

function nextTdaBigBlinds(
  afterBigBlind: number,
  count: number,
  cycle: readonly number[] = TDA_RAMP_MANTISSAS.standard
): number[] {
  const out: number[] = [];
  if (!Number.isFinite(count) || count <= 0) return out;
  const target = Math.trunc(count);
  const floor = Number.isFinite(afterBigBlind) && afterBigBlind > 0 ? Math.trunc(afterBigBlind) : 0;

  let decade = floor > 0 ? Math.max(0, Math.floor(Math.log10(floor / cycle[0])) - 1) : 0;
  let guard = 0;

  while (out.length < target && ++guard <= 10_000) {
    const scale = Math.pow(10, decade);
    for (const mantissa of cycle) {
      const candidate = Math.round(mantissa * scale);
      if (candidate > floor && out.length < target) {
        out.push(candidate);
      }
    }
    decade += 1;
  }

  return out;
}

function standardIntegerAnte(bigBlind: number): number {
  if (!Number.isFinite(bigBlind) || bigBlind <= 0) return 0;
  return Math.max(0, Math.trunc(Math.round((bigBlind * 0.125) / 5) * 5));
}

function isStructureUsingBba(playRows: readonly BlindLevel[]): boolean {
  const anteRows = playRows.filter((row) => row.ante > 0);
  return anteRows.length > 0 && anteRows.every((row) => row.ante === row.bigBlind);
}

// ═══════════════════════════════════════════════════════════════════════════════
// PURE STRUCTURE HELPERS
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Sets Big Blind Ante (`ante = bigBlind`) for every playing level whose
 * 1-based playing-level ordinal is >= `startAtLevel`. Break rows are untouched.
 */
export function applyBbaToLevels(levels: readonly BlindLevel[], startAtLevel = 1): BlindLevel[] {
  const start = Number.isFinite(startAtLevel) ? Math.max(1, Math.trunc(startAtLevel)) : 1;
  let playOrdinal = 0;

  return levels.map((row) => {
    if (row.isBreak) return { ...row };
    playOrdinal += 1;
    return {
      ...row,
      ante: playOrdinal >= start ? Math.max(0, Math.trunc(row.bigBlind)) : 0,
    };
  });
}

/**
 * Appends `count` smooth standard TDA playing levels strictly greater than the
 * last playing level's big blind. Uses BBA if existing levels use BBA, or clean
 * integer antes `Math.round(bb * 0.125 / 5) * 5` otherwise. Playing-level
 * numbers ignore break rows.
 */
export function extendPlayingLevels(levels: readonly BlindLevel[], count = 5): BlindLevel[] {
  const cloned = levels.map((row) => ({ ...row }));
  const safeCount = Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : 0;
  if (safeCount === 0) return cloned;

  const playRows = cloned.filter((row) => !row.isBreak);
  const lastPlay = playRows[playRows.length - 1];
  const useBba = isStructureUsingBba(playRows);
  const durationMinutes =
    lastPlay && Number.isFinite(lastPlay.durationMinutes) && lastPlay.durationMinutes > 0
      ? Math.min(
          MAX_LEVEL_MINUTES,
          Math.max(MIN_LEVEL_MINUTES, Math.trunc(lastPlay.durationMinutes))
        )
      : 10;

  let nextBigBlinds: number[];
  if (!lastPlay) {
    nextBigBlinds = [
      OPENING_BIG_BLIND,
      ...nextTdaBigBlinds(OPENING_BIG_BLIND, Math.max(0, safeCount - 1)),
    ].slice(0, safeCount);
  } else {
    const lastBB = Math.max(2, Math.trunc(lastPlay.bigBlind));
    nextBigBlinds = nextTdaBigBlinds(lastBB, safeCount);
  }

  let nextPlayNumber = playRows.length;
  const appended: BlindLevel[] = nextBigBlinds.map((bb) => {
    nextPlayNumber += 1;
    const bigBlind = Math.trunc(bb);
    const smallBlind = Math.max(1, Math.trunc(bigBlind / 2));
    const ante = useBba ? bigBlind : standardIntegerAnte(bigBlind);
    return {
      level: nextPlayNumber,
      smallBlind,
      bigBlind,
      ante,
      durationMinutes,
    };
  });

  return [...cloned, ...appended];
}

/**
 * Scales the duration of every playing level to `minutes` (clamped 1..60).
 * Break rows remain untouched.
 */
export function scalePlayingLevelDurations(
  levels: readonly BlindLevel[],
  minutes: number
): BlindLevel[] {
  const clamped = Number.isFinite(minutes)
    ? Math.min(MAX_LEVEL_MINUTES, Math.max(MIN_LEVEL_MINUTES, Math.trunc(minutes)))
    : 10;

  return levels.map((row) => {
    if (row.isBreak) return { ...row };
    return {
      ...row,
      durationMinutes: clamped,
    };
  });
}

/**
 * Computes live summary metrics for a blind structure across its playing levels.
 */
export function analyzePlayingStructure(
  levels: readonly BlindLevel[],
  startingChips: number
): PlayingStructureAnalysis {
  const playRows = levels.filter((row) => !row.isBreak);
  const totalMinutes = playRows.reduce((sum, row) => {
    const mins = Number.isFinite(row.durationMinutes)
      ? Math.max(0, Math.trunc(row.durationMinutes))
      : 0;
    return sum + mins;
  }, 0);

  const safeChips =
    Number.isFinite(startingChips) && startingChips > 0 ? Math.trunc(startingChips) : 0;
  const firstBB = playRows[0]?.bigBlind ?? 0;
  const lastBB = playRows[playRows.length - 1]?.bigBlind ?? 0;

  const startingBBs = firstBB > 0 ? Math.trunc(safeChips / firstBB) : 0;
  const finalBBs = lastBB > 0 ? Math.trunc(safeChips / lastBB) : 0;

  let jumpSum = 0;
  let jumpCount = 0;
  for (let i = 1; i < playRows.length; i += 1) {
    const prevBB = playRows[i - 1].bigBlind;
    const currBB = playRows[i].bigBlind;
    if (prevBB > 0) {
      jumpSum += ((currBB - prevBB) / prevBB) * 100;
      jumpCount += 1;
    }
  }

  const avgJumpPct = jumpCount > 0 ? Math.max(0, Math.round(jumpSum / jumpCount)) : 0;

  return {
    playLevels: playRows.length,
    totalMinutes,
    estimatedDuration: `${Math.floor(totalMinutes / 60)}h ${totalMinutes % 60}m`,
    startingBBs,
    finalBBs,
    avgJumpPct,
    isBba: isStructureUsingBba(playRows),
  };
}

// ═══════════════════════════════════════════════════════════════════════════════
// TEMPLATE LADDER GENERATOR
// ═══════════════════════════════════════════════════════════════════════════════

function buildTemplateLadder(options: {
  ramp: MttQuickTemplateBlindRamp;
  levelCount: number;
  levelMinutes: number;
  useBba: boolean;
  anteStartLevel?: number;
}): BlindLevel[] {
  const cycle = TDA_RAMP_MANTISSAS[options.ramp];
  const count = Math.max(20, Math.trunc(options.levelCount));
  const minutes = Math.min(
    MAX_LEVEL_MINUTES,
    Math.max(MIN_LEVEL_MINUTES, Math.trunc(options.levelMinutes))
  );
  const anteStart = options.anteStartLevel ?? (options.useBba ? 1 : 4);

  const bigBlinds = [OPENING_BIG_BLIND, ...nextTdaBigBlinds(OPENING_BIG_BLIND, count - 1, cycle)];
  const rawLevels: BlindLevel[] = bigBlinds.map((bb, index) => {
    const levelNum = index + 1;
    const bigBlind = Math.trunc(bb);
    const smallBlind = Math.max(1, Math.trunc(bigBlind / 2));
    const ante =
      levelNum >= anteStart ? (options.useBba ? bigBlind : standardIntegerAnte(bigBlind)) : 0;
    return {
      level: levelNum,
      smallBlind,
      bigBlind,
      ante,
      durationMinutes: minutes,
    };
  });

  return newTournamentPlayingLevels(mttAndSngOpeningBlinds(rawLevels));
}

// ═══════════════════════════════════════════════════════════════════════════════
// 8 INDUSTRY-STANDARD CLUB ARENA MTT QUICK TEMPLATES
// ═══════════════════════════════════════════════════════════════════════════════

export const MTT_QUICK_TEMPLATES: readonly MttQuickTemplate[] = [
  {
    id: 'daily-deepstack',
    name: 'Daily Deepstack',
    subtitle: '20,000 Chips · 12 Min Levels · Big Blind Ante',
    category: 'Deepstack',
    profileId: 'deep',
    blindRamp: 'slow',
    gameVariant: 'NLH',
    entryRules: 'reentry',
    prizeStyle: 'regular',
    format: 'mtt_reentry',
    startingChips: 20000,
    startingDepthBB: Math.trunc(20000 / OPENING_BIG_BLIND),
    levelMinutes: 12,
    lateRegLevels: 10,
    useBba: true,
    synchronizedBreaks: true,
    defaultBuyIn: 25,
    payoutPercent: 15,
    levels: buildTemplateLadder({
      ramp: 'slow',
      levelCount: 28,
      levelMinutes: 12,
      useBba: true,
    }),
  },
  {
    id: 'nightly-turbo',
    name: 'Nightly Turbo',
    subtitle: '10,000 Chips · 6 Min Levels · Fast Action',
    category: 'Turbo',
    profileId: 'turbo',
    blindRamp: 'turbo',
    gameVariant: 'NLH',
    entryRules: 'reentry',
    prizeStyle: 'regular',
    format: 'mtt_reentry',
    startingChips: 10000,
    startingDepthBB: Math.trunc(10000 / OPENING_BIG_BLIND),
    levelMinutes: 6,
    lateRegLevels: 8,
    useBba: true,
    synchronizedBreaks: true,
    defaultBuyIn: 10,
    payoutPercent: 15,
    levels: buildTemplateLadder({
      ramp: 'turbo',
      levelCount: 24,
      levelMinutes: 6,
      useBba: true,
    }),
  },
  {
    id: 'hyper-turbo',
    name: 'Hyper-Turbo',
    subtitle: '5,000 Chips · 4 Min Levels · High Velocity',
    category: 'Turbo',
    profileId: 'hyper',
    blindRamp: 'hyper_turbo',
    gameVariant: 'NLH',
    entryRules: 'freezeout',
    prizeStyle: 'regular',
    format: 'mtt_freezeout',
    startingChips: 5000,
    startingDepthBB: Math.trunc(5000 / OPENING_BIG_BLIND),
    levelMinutes: 4,
    lateRegLevels: 6,
    useBba: true,
    synchronizedBreaks: true,
    defaultBuyIn: 10,
    payoutPercent: 15,
    levels: buildTemplateLadder({
      ramp: 'hyper_turbo',
      levelCount: 21,
      levelMinutes: 4,
      useBba: true,
    }),
  },
  {
    id: 'weekend-major',
    name: 'Weekend Major',
    subtitle: '30,000 Chips · 15 Min Levels · Championship Ramp',
    category: 'Deepstack',
    profileId: 'deep',
    blindRamp: 'slow',
    gameVariant: 'NLH',
    entryRules: 'reentry',
    prizeStyle: 'regular',
    format: 'mtt_reentry',
    startingChips: 30000,
    startingDepthBB: Math.trunc(30000 / OPENING_BIG_BLIND),
    levelMinutes: 15,
    lateRegLevels: 12,
    useBba: true,
    synchronizedBreaks: true,
    defaultBuyIn: 100,
    payoutPercent: 15,
    levels: buildTemplateLadder({
      ramp: 'slow',
      levelCount: 30,
      levelMinutes: 15,
      useBba: true,
    }),
  },
  {
    id: 'bounty-hunter',
    name: 'Bounty Hunter',
    subtitle: '15,000 Chips · 10 Min Levels · Fixed Knockout',
    category: 'Bounty',
    profileId: 'regular',
    blindRamp: 'standard',
    gameVariant: 'NLH',
    entryRules: 'reentry',
    prizeStyle: 'bounty',
    format: 'bounty',
    startingChips: 15000,
    startingDepthBB: Math.trunc(15000 / OPENING_BIG_BLIND),
    levelMinutes: 10,
    lateRegLevels: 9,
    useBba: true,
    synchronizedBreaks: true,
    defaultBuyIn: 25,
    payoutPercent: 15,
    levels: buildTemplateLadder({
      ramp: 'standard',
      levelCount: 26,
      levelMinutes: 10,
      useBba: true,
    }),
  },
  {
    id: 'progressive-ko',
    name: 'Progressive KO',
    subtitle: '20,000 Chips · 10 Min Levels · Escalating Bounties',
    category: 'Bounty',
    profileId: 'regular',
    blindRamp: 'standard',
    gameVariant: 'NLH',
    entryRules: 'reentry',
    prizeStyle: 'progressive_bounty',
    format: 'progressive_bounty',
    startingChips: 20000,
    startingDepthBB: Math.trunc(20000 / OPENING_BIG_BLIND),
    levelMinutes: 10,
    lateRegLevels: 10,
    useBba: true,
    synchronizedBreaks: true,
    defaultBuyIn: 50,
    payoutPercent: 15,
    levels: buildTemplateLadder({
      ramp: 'standard',
      levelCount: 26,
      levelMinutes: 10,
      useBba: true,
    }),
  },
  {
    id: 'mystery-bounty',
    name: 'Mystery Bounty',
    subtitle: '25,000 Chips · 12 Min Levels · ITM Chest Reveal',
    category: 'Bounty',
    profileId: 'deep',
    blindRamp: 'slow',
    gameVariant: 'NLH',
    entryRules: 'reentry',
    prizeStyle: 'mystery_bounty',
    format: 'mystery_bounty',
    startingChips: 25000,
    startingDepthBB: Math.trunc(25000 / OPENING_BIG_BLIND),
    levelMinutes: 12,
    lateRegLevels: 11,
    useBba: true,
    synchronizedBreaks: true,
    defaultBuyIn: 50,
    payoutPercent: 15,
    levels: buildTemplateLadder({
      ramp: 'slow',
      levelCount: 28,
      levelMinutes: 12,
      useBba: true,
    }),
  },
  {
    id: 'plo-deepstack',
    name: 'PLO Deepstack',
    subtitle: '20,000 Chips · 12 Min Levels · Pot-Limit Omaha',
    category: 'Omaha',
    profileId: 'deep',
    blindRamp: 'slow',
    gameVariant: 'PLO4',
    entryRules: 'reentry',
    prizeStyle: 'regular',
    format: 'mtt_reentry',
    startingChips: 20000,
    startingDepthBB: Math.trunc(20000 / OPENING_BIG_BLIND),
    levelMinutes: 12,
    lateRegLevels: 10,
    useBba: false,
    synchronizedBreaks: true,
    defaultBuyIn: 25,
    payoutPercent: 15,
    levels: buildTemplateLadder({
      ramp: 'slow',
      levelCount: 28,
      levelMinutes: 12,
      useBba: false,
      anteStartLevel: 5,
    }),
  },
] as const;

export function getMttQuickTemplate(id: string): MttQuickTemplate | undefined {
  return MTT_QUICK_TEMPLATES.find((template) => template.id === id);
}
