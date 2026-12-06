/**
 * LEAK DETECTION OVER A PLAYER'S OWN HUD PACKET (2026-12-03, lane STUDY of the Smarter HUD build).
 *
 * Pure. Input is the popup packet the engine serves the player about THEMSELVES at POST /hud/me
 * (`PlayerHudPlayerPacket`); output is a short ranked list of leaks. There is no fetch here, no clock and
 * no person-or-not input: the function reads rates and opportunity counts and nothing else.
 *
 * WHAT A LEAK ROW SAYS
 * A leak DESCRIBES what the numbers show. It never tells the player what to do in a hand (docs/player-hud/
 * BRIEF.md hard rule 3). Every sentence a rule writes names a rate and the typical rate beside it.
 *
 * THIN SAMPLES ARE SILENT. Three gates, all documented in docs/player-hud/LEAKS.md:
 *   1. The packet as a whole: fewer than LEAK_MIN_HANDS lifetime hands, or the engine's own sample meter
 *      below LEAK_MIN_CONFIDENCE, and nothing is analysed at all (status 'thin').
 *   2. Each rule: the statistic's own opportunity count `n` must reach the rule's `minOpportunities`.
 *   3. The engine's population read: when a statistic carries a `tone` (where the rate sits against the
 *      population of the same game family and format) a rule fires only if the tone agrees with it.
 *
 * THE MIDDLE A RULE MEASURES FROM, AND PRINTS AS "TYPICAL", in order of preference:
 *   a. a live middle the caller passes (`options.populationMid[statId]`);
 *   b. the packet's own `mid` on the statistic (the population prior the engine shrank the rate toward and
 *      judged the tone against, in percent; the engine sends it since lane ENGINE-INTEGRATE, 2026-12-03);
 *   c. the written reference middle in the table below, only when the packet carries none (an engine
 *      build older than the field, or a statistic the population has no figure for).
 *
 * THE RULES ARE A TABLE. One row per leak in LEAK_RULES; add a row to add a leak. The unit test
 * (tests/unit/playerHudLeaks.test.ts) walks the table, so a new row is exercised without a new test body.
 */
import type { PlayerHudFormat, PlayerHudPlayerPacket, PlayerHudStat } from '../playerHudTypes';

/** Nothing is analysed below this many lifetime hands in the game family. */
export const LEAK_MIN_HANDS = 300;
/** The engine's sample meter: 0 none, 1 thin, 2 fair, 3 solid. Nothing is analysed below fair. */
export const LEAK_MIN_CONFIDENCE = 2;
/** The section shows at most this many leaks. */
export const LEAK_MAX_ROWS = 5;

export type LeakId =
  | 'vpipHigh'
  | 'passivePreflop'
  | 'foldToThreeBetHigh'
  | 'threeBetLow'
  | 'foldToCbetHigh'
  | 'showdownHigh'
  | 'showdownLow'
  | 'shortShoveLow';

export type LeakDirection = 'high' | 'low';

/** The game families the reference middles are written for. */
export type LeakFamily = 'nlh' | 'plo4' | 'plo5';

const TOURNAMENT_FORMATS: readonly PlayerHudFormat[] = ['tournament', 'sng', 'spin', 'satellite'];
const EVERY_FORMAT: readonly PlayerHudFormat[] = ['cash', ...TOURNAMENT_FORMATS];

export interface LeakRule {
  id: LeakId;
  /** The row's headline. */
  title: string;
  /** The label of the statistic the row prints. */
  statLabel: string;
  /** The packet statistic ids this rule reads, first match wins (the contract names examples, not a closed list). */
  statIds: readonly string[];
  /** Which side of the middle is the leak. */
  direction: LeakDirection;
  /** The formats the rule applies to. */
  formats: readonly PlayerHudFormat[];
  /** Opportunities the statistic needs before the rule may speak. */
  minOpportunities: number;
  /**
   * Reference middle per family, in percent. Null means no reference is written down for it: the rule then
   * needs a live middle from the caller, or (with `needsEngineTone`) the engine's own population read.
   */
  mid: Readonly<Record<LeakFamily, number | null>>;
  /** Percentage points from the middle at which the rule fires (inclusive). */
  margin: number;
  /** Fire only when the engine itself says the rate sits on this side of its population. */
  needsEngineTone?: boolean;
  /**
   * Subset of `statIds` that mix stack depths and therefore cannot use the rule's written `mid` fallback:
   * when one of these ids matches, the rule speaks only on `stat.tone === rule.direction` or a live
   * caller/packet `mid`.
   */
  toneOnlyStatIds?: readonly string[];
  /**
   * A second statistic the rule compares against (too passive preflop reads PFR against VPIP). The rule then
   * fires on the GAP between the two, `gap[family]` points or more, instead of on distance from the middle.
   */
  against?: {
    statIds: readonly string[];
    minOpportunities: number;
    gap: Readonly<Record<LeakFamily, number>>;
  };
  /** One plain sentence about what the numbers show. Title Case, no advice. */
  describe: (ctx: LeakSentenceContext) => string;
}

export interface LeakSentenceContext {
  /** the player's rate, printed (e.g. "41.0%") */
  value: string;
  /** the typical rate, printed, or null when no middle is known */
  typical: string | null;
  /** the compared statistic's rate, printed, when the rule has one */
  against: string | null;
}

/**
 * REFERENCE MIDDLES. Round figures for online ring and tournament play. They are NOT measured from this
 * platform and are the FALLBACK only: the packet's `mid` (the engine's live population middle for the
 * statistic) replaces them whenever it is present, as does a `populationMid` the caller passes, and whenever
 * the engine's `tone` is present it has the last word on whether a rate is out of line.
 */
export const LEAK_RULES: readonly LeakRule[] = [
  {
    id: 'vpipHigh',
    title: 'Plays Too Many Hands',
    statLabel: 'VPIP',
    statIds: ['vpip'],
    direction: 'high',
    formats: EVERY_FORMAT,
    minOpportunities: 300,
    mid: { nlh: 24, plo4: 34, plo5: 40 },
    margin: 12,
    describe: ({ value, typical }) =>
      typical
        ? `You Put Chips In Before The Flop In ${value} Of Hands, Against A Typical ${typical}.`
        : `You Put Chips In Before The Flop In ${value} Of Hands, More Than Most Players Here.`,
  },
  {
    id: 'passivePreflop',
    title: 'Too Passive Before The Flop',
    statLabel: 'PFR',
    statIds: ['pfr'],
    direction: 'low',
    formats: EVERY_FORMAT,
    minOpportunities: 300,
    mid: { nlh: 18, plo4: 20, plo5: 22 },
    margin: 0,
    against: {
      statIds: ['vpip'],
      minOpportunities: 300,
      gap: { nlh: 16, plo4: 22, plo5: 26 },
    },
    describe: ({ value, against }) =>
      `You Enter ${against ?? 'Many'} Of Hands Before The Flop But Raise In Only ${value}.`,
  },
  {
    id: 'foldToThreeBetHigh',
    title: 'Folds Too Often To 3-Bets',
    statLabel: 'Fold To 3-Bet',
    statIds: ['foldTo3Bet', 'foldToThreeBet', 'foldTo3bet', 'f3bet'],
    direction: 'high',
    formats: EVERY_FORMAT,
    minOpportunities: 40,
    mid: { nlh: 55, plo4: 50, plo5: 48 },
    margin: 13,
    describe: ({ value, typical }) =>
      typical
        ? `After Raising, You Fold To A 3-Bet ${value} Of The Time, Against A Typical ${typical}.`
        : `After Raising, You Fold To A 3-Bet ${value} Of The Time, More Than Most Players Here.`,
  },
  {
    id: 'threeBetLow',
    title: 'Rarely 3-Bets',
    statLabel: '3-Bet',
    statIds: ['threeBet', '3bet'],
    direction: 'low',
    formats: EVERY_FORMAT,
    minOpportunities: 150,
    mid: { nlh: 7, plo4: 6, plo5: 6 },
    margin: 3.5,
    describe: ({ value, typical }) =>
      typical
        ? `Facing A Raise Before The Flop, You Re-Raise ${value} Of The Time, Against A Typical ${typical}.`
        : `Facing A Raise Before The Flop, You Re-Raise ${value} Of The Time, Less Than Most Players Here.`,
  },
  {
    id: 'foldToCbetHigh',
    title: 'Folds Too Often To Continuation Bets',
    statLabel: 'Fold To C-Bet',
    statIds: ['foldToCbetFlop', 'foldToCbet'],
    direction: 'high',
    formats: EVERY_FORMAT,
    minOpportunities: 50,
    mid: { nlh: 45, plo4: 40, plo5: 40 },
    margin: 15,
    describe: ({ value, typical }) =>
      typical
        ? `Facing A Flop Continuation Bet, You Fold ${value} Of The Time, Against A Typical ${typical}.`
        : `Facing A Flop Continuation Bet, You Fold ${value} Of The Time, More Than Most Players Here.`,
  },
  {
    id: 'showdownHigh',
    title: 'Goes To Showdown Too Often',
    statLabel: 'WTSD',
    statIds: ['wtsd'],
    direction: 'high',
    formats: EVERY_FORMAT,
    minOpportunities: 100,
    mid: { nlh: 27, plo4: 28, plo5: 29 },
    margin: 8,
    describe: ({ value, typical }) =>
      typical
        ? `After Seeing A Flop, You Reach Showdown ${value} Of The Time, Against A Typical ${typical}.`
        : `After Seeing A Flop, You Reach Showdown ${value} Of The Time, More Than Most Players Here.`,
  },
  {
    id: 'showdownLow',
    title: 'Goes To Showdown Too Rarely',
    statLabel: 'WTSD',
    statIds: ['wtsd'],
    direction: 'low',
    formats: EVERY_FORMAT,
    minOpportunities: 100,
    mid: { nlh: 27, plo4: 28, plo5: 29 },
    margin: 8,
    describe: ({ value, typical }) =>
      typical
        ? `After Seeing A Flop, You Reach Showdown ${value} Of The Time, Against A Typical ${typical}.`
        : `After Seeing A Flop, You Reach Showdown ${value} Of The Time, Less Than Most Players Here.`,
  },
  {
    id: 'shortShoveLow',
    title: 'Shoves Too Rarely When Short',
    statLabel: 'Shove Rate',
    statIds: ['shoveUnder10', 'shove10To15', 'shove'],
    direction: 'low',
    formats: TOURNAMENT_FORMATS,
    minOpportunities: 40,
    // Reference middle applies to short-stack bands (shoveUnder10, shove10To15); unbanded 'shove' counts
    // deep-stack opens too and stays gated behind engine tone or a live/packet middle (toneOnlyStatIds).
    mid: { nlh: 38, plo4: 34, plo5: 34 },
    margin: 18,
    toneOnlyStatIds: ['shove'],
    describe: ({ value, typical }) =>
      typical
        ? `With A Short Stack, You Move All In ${value} Of The Time, Against A Typical ${typical}.`
        : `With A Short Stack, You Move All In ${value} Of The Time, Less Than Most Players Here.`,
  },
];

export interface Leak {
  id: LeakId;
  title: string;
  /** what the numbers show, one sentence */
  description: string;
  /** the id of the packet statistic the rule read */
  statId: string;
  statLabel: string;
  direction: LeakDirection;
  /** the player's rate in percent, one decimal */
  value: number;
  /** the population middle in percent, or null when neither a live nor a reference middle is known */
  populationMid: number | null;
  /** where that middle came from: the caller, the packet's own `mid`, or the written reference figure */
  midSource: 'caller' | 'packet' | 'reference' | null;
  /** opportunities behind the player's rate */
  sample: number;
  /** how far past its line the rate sits, in units of the rule's own margin; ranks the list */
  score: number;
}

export type LeakReport =
  | { status: 'thin'; hands: number; handsNeeded: number; leaks: [] }
  | { status: 'clear'; hands: number; leaks: [] }
  | { status: 'leaks'; hands: number; leaks: Leak[] };

export interface DetectLeaksOptions {
  /** Live population middles in percent, keyed by packet statistic id. Replaces the reference middle. */
  populationMid?: Readonly<Record<string, number>>;
}

const pct = (n: number): string => `${n.toFixed(1)}%`;

function leakFamily(family: string): LeakFamily | null {
  return family === 'nlh' || family === 'plo4' || family === 'plo5' ? family : null;
}

function usable(
  stat: PlayerHudStat | undefined,
  minOpportunities: number
): stat is PlayerHudStat & {
  pct: number;
} {
  return (
    !!stat &&
    typeof stat.pct === 'number' &&
    Number.isFinite(stat.pct) &&
    typeof stat.n === 'number' &&
    Number.isFinite(stat.n) &&
    stat.n >= minOpportunities
  );
}

function indexStats(packet: PlayerHudPlayerPacket): Map<string, PlayerHudStat> {
  const byId = new Map<string, PlayerHudStat>();
  for (const group of Array.isArray(packet.groups) ? packet.groups : []) {
    for (const stat of Array.isArray(group?.stats) ? group.stats : []) {
      if (stat && typeof stat.id === 'string' && !byId.has(stat.id)) byId.set(stat.id, stat);
    }
  }
  return byId;
}

function firstOf(
  byId: Map<string, PlayerHudStat>,
  ids: readonly string[]
): PlayerHudStat | undefined {
  for (const id of ids) {
    const stat = byId.get(id);
    if (stat) return stat;
  }
  return undefined;
}

/** One rule against one packet. Null when the rule does not apply, lacks its sample, or does not fire. */
export function evaluateLeakRule(
  rule: LeakRule,
  packet: PlayerHudPlayerPacket,
  options: DetectLeaksOptions = {}
): Leak | null {
  if (!rule.formats.includes(packet.format)) return null;
  const byId = indexStats(packet);
  const stat = firstOf(byId, rule.statIds);
  if (!usable(stat, rule.minOpportunities)) return null;

  // The engine's population read has the last word when it is present.
  if (stat.tone !== null && stat.tone !== undefined && stat.tone !== rule.direction) return null;
  if (rule.needsEngineTone && stat.tone !== rule.direction) return null;

  const toneOnlyStat = Boolean(rule.toneOnlyStatIds?.includes(stat.id));
  const family = leakFamily(packet.family);
  const live = options.populationMid?.[stat.id];
  const sent = stat.mid;
  const reference = !toneOnlyStat && family ? rule.mid[family] : null;
  let mid: number | null;
  let midSource: Leak['midSource'];
  if (typeof live === 'number' && Number.isFinite(live)) {
    mid = live;
    midSource = 'caller';
  } else if (typeof sent === 'number' && Number.isFinite(sent)) {
    mid = sent;
    midSource = 'packet';
  } else {
    mid = reference;
    midSource = reference === null ? null : 'reference';
  }
  if (toneOnlyStat && stat.tone !== rule.direction && mid === null) return null;

  let score: number;
  let againstText: string | null = null;
  if (rule.against) {
    if (!family) return null;
    const other = firstOf(byId, rule.against.statIds);
    if (!usable(other, rule.against.minOpportunities)) return null;
    const gap = other.pct - stat.pct;
    const line = rule.against.gap[family];
    if (gap < line) return null;
    score = gap / line;
    againstText = pct(other.pct);
  } else if (rule.needsEngineTone || (toneOnlyStat && mid === null)) {
    // Fired on the engine's read alone; rank it by distance when a middle is known, else at the line.
    score = mid !== null && mid > 0 ? 1 + Math.abs(stat.pct - mid) / mid : 1;
  } else {
    if (mid === null) return null;
    const distance = rule.direction === 'high' ? stat.pct - mid : mid - stat.pct;
    if (distance < rule.margin) return null;
    score = rule.margin > 0 ? distance / rule.margin : 1;
  }

  return {
    id: rule.id,
    title: rule.title,
    description: rule.describe({
      value: pct(stat.pct),
      typical: mid === null ? null : pct(mid),
      against: againstText,
    }),
    statId: stat.id,
    statLabel: rule.statLabel,
    direction: rule.direction,
    value: stat.pct,
    populationMid: mid,
    midSource,
    sample: Math.round(stat.n),
    score,
  };
}

/**
 * The ranked leak list for a player's own packet. Ranked by how far past its line each rate sits, ties in
 * table order, at most LEAK_MAX_ROWS.
 */
export function detectLeaks(
  packet: PlayerHudPlayerPacket | null | undefined,
  options: DetectLeaksOptions = {}
): LeakReport {
  const hands =
    packet && typeof packet.hands === 'number' && Number.isFinite(packet.hands)
      ? Math.max(0, Math.round(packet.hands))
      : 0;
  if (!packet || hands < LEAK_MIN_HANDS || !(packet.confidence >= LEAK_MIN_CONFIDENCE)) {
    return {
      status: 'thin',
      hands,
      handsNeeded: Math.max(0, LEAK_MIN_HANDS - hands),
      leaks: [],
    };
  }
  const found: { leak: Leak; order: number }[] = [];
  LEAK_RULES.forEach((rule, order) => {
    const leak = evaluateLeakRule(rule, packet, options);
    if (leak) found.push({ leak, order });
  });
  if (found.length === 0) return { status: 'clear', hands, leaks: [] };
  found.sort((a, b) => b.leak.score - a.leak.score || a.order - b.order);
  return { status: 'leaks', hands, leaks: found.slice(0, LEAK_MAX_ROWS).map((f) => f.leak) };
}
