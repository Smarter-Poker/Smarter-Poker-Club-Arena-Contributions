/**
 * THE SMARTER HUD: THE BUILDER (2026-12-03, lane ENGINE-READ). Pure: no I/O, no clock of its own, no store.
 *
 * From one lifetime public profile (engine/opponentHud/OpponentHudProfile.ts), the population priors of its game
 * family, the table's format and a clock, it makes the seat plate (PlayerHudSeat) and the popup groups
 * (PlayerHudGroup[]) of PlayerHudContract.ts.
 *
 * WHAT IT MAY READ. profile.family, profile.hands, profile.life, profile.rec, profile.recAt and profile.xc: counts of
 * public events. Nothing else of the profile, and no other input says anything about who the player is: the
 * signature is (profile, priors, format, at). Every seat goes through the same code.
 *
 * ONE FORMULA, ON LIFETIME COUNTS (lane ENGINE-FIX, review M4). For a statistic with LIFETIME opportunities n and hits
 * h (profile.life: every hand ever counted, never decayed), population prior p0 and weight k:
 *     rate = (h + k * p0) / (n + k)
 * k is the family's measured k clamped to [HUD_K_MIN, HUD_K_MAX]. The printed `n` is that same n, so the number and
 * the sample beside it are the same evidence. (The Horses' decision input, OpponentHud.ts hudStat, blends a quarter
 * of the lifetime layer with a seven-day decayed layer; that is a model of how a player is playing NOW and it is the
 * wrong formula for a display that prints a lifetime sample. The recency layer is read here for the TREND only.)
 *
 * WITH NO POPULATION PRIOR NOTHING IS INVENTED. When the population has no figure for the statistic (the priors are
 * not loaded yet, their read failed, or the population row lacks it) the RAW lifetime rate h / n is printed, and
 * only when n is at least PLAYER_HUD_RAW_RATE_MIN_N (20). Below that the rate is null (the plate prints a dash) and
 * n is still sent. A rate is never shrunk toward 50%. The floor is 20 because a raw rate from fewer opportunities
 * is noise: one opportunity prints 0% or 100%, and at 20 one more hit still moves the figure by five points.
 * Rates are printed in percent to one decimal.
 *
 * THREE KINDS OF SOURCE
 * - 'stat'  one registry statistic (HUD_STATS), its lifetime counts shrunk as above.
 * - 'pool'  several registry statistics counted together: the numerators (h + k * p0) and the denominators (n + k)
 *           of the parts are summed, so the pooled rate is the same formula over the pooled events. If ANY part has
 *           no population prior the pool is the raw pooled rate under the floor rule above.
 * - 'exact' exact lifetime counters (profile.xc, HUD_EXACT_COUNTERS): plain integers, never decayed, so n and h are
 *           the lifetime counts themselves; the prior and k are those of the named parent statistic when there is
 *           one. A profile built before the counters existed has no xc and the statistic is LEFT OUT (never zero).
 *
 * TONE (where the rate sits against the population prior p0 of the same family): margin = max(3 points, 20% of
 * p0); 'high' when rate - p0 >= margin, 'low' when p0 - rate >= margin, else 'mid'. Null when the player has no
 * opportunity yet or the population has no prior.
 *
 * TREND (the seven-day recency layer against the lifetime layer, registry statistics only): needs at least
 * PLAYER_HUD_TREND_MIN_RECENT recency-weighted opportunities and PLAYER_HUD_TREND_MIN_LIFETIME lifetime
 * opportunities; 'up' when recent rate - lifetime rate >= max(5 points, 25% of the lifetime rate), 'down' when it is
 * that far below, else null. Exact counters have no recency layer: their trend is always null.
 *
 * CONFIDENCE (lifetime hands in the family): 0 none (0 hands), 1 thin (1 to 99), 2 fair (100 to 499), 3 solid
 * (500 or more).
 *
 * n is the LIFETIME opportunity count behind the statistic, rounded: the sample the rate was computed from.
 *
 * mid is the population prior p0 in percent to one decimal (for a pooled statistic, the k-weighted prior of its
 * parts); null when the population has none.
 */
import {
  HUD_DEFAULT_K,
  HUD_K_MAX,
  HUD_K_MIN,
  type HudPriors,
} from '../../engine/opponentHud/OpponentHud.js';
import {
  HUD_CBR_SIZES,
  HUD_POSITIONS,
  HUD_RECENCY_HALF_LIFE_MS,
  HUD_TABLE_SIZES,
  type HudPosition,
  type HudTableSize,
  type OpponentHudProfile,
} from '../../engine/opponentHud/OpponentHudProfile.js';
import type {
  PlayerHudFormat,
  PlayerHudGroup,
  PlayerHudSeat,
  PlayerHudStat,
  PlayerHudTone,
} from './PlayerHudContract.js';

export const PLAYER_HUD_TONE_MIN_MARGIN = 0.03;
export const PLAYER_HUD_TONE_RELATIVE_MARGIN = 0.2;
export const PLAYER_HUD_TREND_MIN_RECENT = 20;
export const PLAYER_HUD_TREND_MIN_LIFETIME = 100;
export const PLAYER_HUD_TREND_MIN_MARGIN = 0.05;
export const PLAYER_HUD_TREND_RELATIVE_MARGIN = 0.25;
export const PLAYER_HUD_CONFIDENCE_FAIR_HANDS = 100;
export const PLAYER_HUD_CONFIDENCE_SOLID_HANDS = 500;
/** with no population prior, the raw rate prints only from this many opportunities; below it the rate is null */
export const PLAYER_HUD_RAW_RATE_MIN_N = 20;

export type PlayerHudSource =
  | { kind: 'stat'; stat: string }
  | { kind: 'pool'; stats: readonly string[] }
  | { kind: 'exact'; hits: readonly string[]; opps: readonly string[]; prior?: string };

export interface PlayerHudStatSpec {
  id: string;
  /** the short label the plate prints */
  label: string;
  /** the label the popup prints */
  title: string;
  source: PlayerHudSource;
}

const POST = ['f', 't', 'r'] as const;
const PLAYERS = ['hu', 'mw'] as const;
const sizes = <T>(fn: (z: HudTableSize) => T): T[] => HUD_TABLE_SIZES.map(fn);

/** the pooled aggression rate: his first unopened decision of each postflop street (hit = he bets) and his first
 *  decision facing a bet on each street (hit = he raises) */
export const PLAYER_HUD_AGGRESSION_STATS: readonly string[] = Object.freeze([
  ...POST.map((s) => `${s}.betCk`),
  ...POST.map((s) => `${s}.rBet`),
]);

const cbr = (answer: readonly string[], size?: string): PlayerHudSource => {
  const zs = size ? [size] : [...HUD_CBR_SIZES];
  const keys = (k: string) => PLAYERS.flatMap((pl) => zs.map((z) => `f.cbr.${pl}.${z}.${k}`));
  return {
    kind: 'exact',
    hits: answer.flatMap(keys),
    opps: keys('opps'),
    prior: answer[0] === 'fold' ? 'f.fBet' : answer[0] === 'call' ? 'f.cBet' : 'f.rBet',
  };
};

const SPECS: readonly PlayerHudStatSpec[] = [
  { id: 'vpip', label: 'VPIP', title: 'VPIP', source: { kind: 'stat', stat: 'pf.vpip' } },
  { id: 'pfr', label: 'PFR', title: 'PFR', source: { kind: 'stat', stat: 'pf.pfr' } },
  { id: 'threeBet', label: '3-Bet', title: '3-Bet', source: { kind: 'stat', stat: 'pf.3bet' } },
  {
    id: 'foldTo3Bet',
    label: 'F3B',
    title: 'Fold To 3-Bet',
    source: { kind: 'stat', stat: 'pf.f3bet' },
  },
  { id: 'fourBet', label: '4-Bet', title: '4-Bet', source: { kind: 'stat', stat: 'pf.4bet' } },
  { id: 'open', label: 'Open', title: 'Open Raise', source: { kind: 'stat', stat: 'pf.open' } },
  { id: 'limp', label: 'Limp', title: 'Limp', source: { kind: 'stat', stat: 'pf.limp' } },
  { id: 'coldCall', label: 'CC', title: 'Cold Call', source: { kind: 'stat', stat: 'pf.cc' } },
  {
    id: 'blindFoldToRaise',
    label: 'BFR',
    title: 'Blind Fold To Raise',
    source: {
      kind: 'exact',
      hits: sizes((z) => `pf.bvo.${z}.fold`),
      opps: sizes((z) => `pf.bvo.${z}.opps`),
    },
  },
  {
    id: 'af',
    label: 'Agg',
    title: 'Aggression',
    source: { kind: 'pool', stats: PLAYER_HUD_AGGRESSION_STATS },
  },
  { id: 'cbetFlop', label: 'CBet', title: 'Flop C-Bet', source: { kind: 'stat', stat: 'f.cbet' } },
  {
    id: 'barrelTurn',
    label: 'Turn',
    title: 'Turn Barrel',
    source: { kind: 'stat', stat: 't.barrel' },
  },
  {
    id: 'barrelRiver',
    label: 'River',
    title: 'River Barrel',
    source: { kind: 'stat', stat: 'r.barrel' },
  },
  { id: 'foldToCbetFlop', label: 'FCB', title: 'Fold To C-Bet', source: cbr(['fold']) },
  // an all-in for less than the bet is a call of what he had left
  { id: 'callCbetFlop', label: 'CCB', title: 'Call C-Bet', source: cbr(['call', 'shortAllIn']) },
  { id: 'raiseCbetFlop', label: 'RCB', title: 'Raise C-Bet', source: cbr(['raise']) },
  {
    id: 'wtsd',
    label: 'WTSD',
    title: 'Went To Showdown',
    source: { kind: 'stat', stat: 'sd.wtsd' },
  },
  // the short label is words, never the trade abbreviation with a currency sign in it (no money is meant)
  {
    id: 'wsd',
    label: 'Won At SD',
    title: 'Won At Showdown',
    source: { kind: 'stat', stat: 'sd.wsd' },
  },
];

const TABLE_SIZE_TITLE: Record<HudTableSize, string> = {
  hu: 'Heads Up',
  sh: '6-Max',
  fr: 'Full Ring',
};
const TABLE_SIZE_ID: Record<HudTableSize, string> = { hu: 'Hu', sh: 'Sh', fr: 'Fr' };
const BY_TABLE_SIZE: readonly { id: string; title: string; stat: string }[] = [
  { id: 'vpip', title: 'VPIP', stat: 'pf.vpip' },
  { id: 'pfr', title: 'PFR', stat: 'pf.pfr' },
  { id: 'threeBet', title: '3-Bet', stat: 'pf.3bet' },
];
/** the table-size split of VPIP, PFR and 3-Bet (exact counters; shown only for a size he has played) */
const TABLE_SIZE_SPECS: readonly PlayerHudStatSpec[] = BY_TABLE_SIZE.flatMap((b) =>
  sizes(
    (z): PlayerHudStatSpec => ({
      id: `${b.id}${TABLE_SIZE_ID[z]}`,
      label: `${b.title} ${TABLE_SIZE_TITLE[z]}`,
      title: `${b.title} ${TABLE_SIZE_TITLE[z]}`,
      source: {
        kind: 'exact',
        hits: [`${b.stat}.${z}.hits`],
        opps: [`${b.stat}.${z}.opps`],
        prior: b.stat,
      },
    })
  )
);

const CBR_SIZE_TITLE: Record<(typeof HUD_CBR_SIZES)[number], string> = {
  small: 'Small',
  half: 'Half Pot',
  twothirds: 'Two Thirds',
  pot: 'Pot',
};
const CBR_SIZE_ID: Record<(typeof HUD_CBR_SIZES)[number], string> = {
  small: 'Small',
  half: 'Half',
  twothirds: 'TwoThirds',
  pot: 'Pot',
};
const CBR_ANSWERS: readonly { id: string; verb: string; keys: readonly string[] }[] = [
  { id: 'foldToCbetFlop', verb: 'Fold To', keys: ['fold'] },
  { id: 'callCbetFlop', verb: 'Call', keys: ['call', 'shortAllIn'] },
  { id: 'raiseCbetFlop', verb: 'Raise', keys: ['raise'] },
];
/** his answer to a flop continuation bet by its size (exact counters; shown only for a size he has faced) */
const CBR_SIZE_SPECS: readonly PlayerHudStatSpec[] = HUD_CBR_SIZES.flatMap((z) =>
  CBR_ANSWERS.map(
    (a): PlayerHudStatSpec => ({
      id: `${a.id}${CBR_SIZE_ID[z]}`,
      label: `${a.verb} ${CBR_SIZE_TITLE[z]} C-Bet`,
      title: `${a.verb} ${CBR_SIZE_TITLE[z]} C-Bet`,
      source: cbr(a.keys, z),
    })
  )
);

const POSITION_TITLE: Record<HudPosition, string> = {
  BTN: 'Button',
  CO: 'Cutoff',
  EP: 'Early And Middle',
  SB: 'Small Blind',
  BB: 'Big Blind',
};
const POSITION_SPECS: readonly PlayerHudStatSpec[] = [
  ...HUD_POSITIONS.map(
    (p): PlayerHudStatSpec => ({
      id: `vpip${p}`,
      label: `VPIP ${POSITION_TITLE[p]}`,
      title: `VPIP ${POSITION_TITLE[p]}`,
      source: { kind: 'stat', stat: `pf.vpip@${p}` },
    })
  ),
  ...HUD_POSITIONS.map(
    (p): PlayerHudStatSpec => ({
      id: `pfr${p}`,
      label: `PFR ${POSITION_TITLE[p]}`,
      title: `PFR ${POSITION_TITLE[p]}`,
      source: { kind: 'stat', stat: `pf.pfr@${p}` },
    })
  ),
];

/** Every display statistic the builder can print, with its source in the profile (the mapping table). */
export const PLAYER_HUD_STAT_SPECS: readonly PlayerHudStatSpec[] = Object.freeze([
  ...SPECS,
  ...TABLE_SIZE_SPECS,
  ...CBR_SIZE_SPECS,
  ...POSITION_SPECS,
]);
const SPEC_BY_ID = new Map(PLAYER_HUD_STAT_SPECS.map((s) => [s.id, s]));
const spec = (id: string): PlayerHudStatSpec => {
  const s = SPEC_BY_ID.get(id);
  if (!s) throw new Error(`player hud statistic not defined: ${id}`);
  return s;
};

/**
 * The four statistics of the seat plate, in display order (a phone prints the first two). Hold'em: VPIP, PFR,
 * 3-Bet, Aggression. Omaha: VPIP, PFR, 3-Bet, Went To Showdown. These are the four the LIFETIME profile can print,
 * and they are the cash plate. The lifetime profile holds no statistic that exists only in a tournament, so the
 * plate of a tournament, sit and go, satellite or spin table is made in PlayerHudFormatBuilder.ts, which starts
 * from these four and puts the format profile's numbers and the open-shove rate in their place.
 */
export function playerHudPlateIds(family: string, format: PlayerHudFormat): readonly string[] {
  void format;
  return family === 'nlh' ? ['vpip', 'pfr', 'threeBet', 'af'] : ['vpip', 'pfr', 'threeBet', 'wtsd'];
}

export function playerHudConfidence(hands: number): 0 | 1 | 2 | 3 {
  if (!(hands > 0)) return 0;
  if (hands < PLAYER_HUD_CONFIDENCE_FAIR_HANDS) return 1;
  return hands < PLAYER_HUD_CONFIDENCE_SOLID_HANDS ? 2 : 3;
}

interface Part {
  /** lifetime (or exact) opportunities and hits the rate is made of */
  n: number;
  hits: number;
  prior: number | null;
  k: number;
  /** lifetime opportunities and hits (the printed n; the trend's long side) */
  lifeN: number;
  lifeHits: number;
  /** recency-weighted opportunities and hits at the clock; null when the source has no recency layer */
  recN: number | null;
  recHits: number | null;
}

const priorOf = (
  priors: HudPriors,
  stat: string | undefined
): { prior: number | null; k: number } => {
  const pri = stat ? priors[stat] : undefined;
  if (!pri || !Number.isFinite(pri[0]) || !Number.isFinite(pri[1]))
    return { prior: null, k: HUD_DEFAULT_K };
  return {
    prior: Math.min(1, Math.max(0, pri[0])),
    k: Math.min(HUD_K_MAX, Math.max(HUD_K_MIN, pri[1])),
  };
};

function statPart(p: OpponentHudProfile, priors: HudPriors, stat: string, at: number): Part {
  const life = p.life[stat] ?? [0, 0];
  const rec = p.rec[stat] ?? [0, 0];
  const decay = at > p.recAt ? Math.pow(0.5, (at - p.recAt) / HUD_RECENCY_HALF_LIFE_MS) : 1;
  // the rate is made of the LIFETIME counts; the recency layer below feeds the trend and nothing else
  const n = Number.isFinite(life[0]) ? Math.max(0, life[0]) : 0;
  const hits = Number.isFinite(life[1]) ? Math.min(n, Math.max(0, life[1])) : 0;
  return {
    n,
    hits,
    ...priorOf(priors, stat),
    lifeN: n,
    lifeHits: hits,
    recN: Math.max(0, rec[0]) * decay,
    recHits: Math.min(Math.max(0, rec[0]), Math.max(0, rec[1])) * decay,
  };
}

function parts(
  p: OpponentHudProfile,
  priors: HudPriors,
  source: PlayerHudSource,
  at: number
): Part[] | null {
  if (source.kind === 'stat') return [statPart(p, priors, source.stat, at)];
  if (source.kind === 'pool') return source.stats.map((s) => statPart(p, priors, s, at));
  const xc = p.xc;
  if (!xc) return null;
  const sum = (keys: readonly string[]) =>
    keys.reduce((t, k) => t + (Number.isFinite(xc[k]) ? Math.max(0, xc[k]) : 0), 0);
  const n = sum(source.opps);
  const hits = Math.min(n, sum(source.hits));
  return [
    {
      n,
      hits,
      ...priorOf(priors, source.prior),
      lifeN: n,
      lifeHits: hits,
      recN: null,
      recHits: null,
    },
  ];
}

const pct1 = (rate: number): number => Math.round(rate * 1000) / 10;

function toneOf(rate: number, prior: number): PlayerHudTone {
  const margin = Math.max(PLAYER_HUD_TONE_MIN_MARGIN, PLAYER_HUD_TONE_RELATIVE_MARGIN * prior);
  // a hair of slack so a difference of exactly the margin is not lost to binary rounding
  if (rate - prior >= margin - 1e-12) return 'high';
  if (prior - rate >= margin - 1e-12) return 'low';
  return 'mid';
}

/** A display statistic with the exact figures it was made of (PlayerHudFormatBuilder.ts shrinks toward `rate`). */
export interface PlayerHudStatDetail {
  stat: PlayerHudStat;
  /** the unrounded rate printed in `stat.pct` (null when it is null) */
  rate: number | null;
  /** the population prior the tone was judged against (null: none) */
  prior: number | null;
  /** the shrinkage weight of the statistic (the pooled weight for a pool) */
  k: number;
}

/**
 * One display statistic of one profile with its exact figures; null when the profile cannot hold it (an
 * exact-counter statistic on a profile built before the counters existed).
 */
export function buildPlayerHudStatDetail(
  profile: OpponentHudProfile,
  priors: HudPriors,
  s: PlayerHudStatSpec,
  at: number,
  label: 'label' | 'title' = 'label'
): PlayerHudStatDetail | null {
  const ps = parts(profile, priors, s.source, at);
  if (!ps) return null;
  let num = 0;
  let den = 0;
  let n = 0;
  let hits = 0;
  let lifeN = 0;
  let lifeHits = 0;
  let recN: number | null = 0;
  let recHits = 0;
  let priorNum = 0;
  let priorDen = 0;
  let everyPartHasPrior = true;
  for (const part of ps) {
    n += part.n;
    hits += part.hits;
    lifeN += part.lifeN;
    lifeHits += part.lifeHits;
    if (part.recN === null || part.recHits === null || recN === null) recN = null;
    else {
      recN += part.recN;
      recHits += part.recHits;
    }
    if (part.prior === null) everyPartHasPrior = false;
    else {
      num += part.hits + part.k * part.prior;
      den += part.n + part.k;
      priorNum += part.k * part.prior;
      priorDen += part.k;
    }
  }
  const prior = everyPartHasPrior && priorDen > 0 ? priorNum / priorDen : null;
  // every part has a population prior: the shrunk rate. Otherwise the raw rate, and only from the floor up.
  const rate =
    prior !== null && den > 0
      ? num / den
      : n >= PLAYER_HUD_RAW_RATE_MIN_N
        ? Math.min(1, hits / n)
        : null;
  let trend: PlayerHudStat['trend'] = null;
  if (
    recN !== null &&
    recN >= PLAYER_HUD_TREND_MIN_RECENT &&
    lifeN >= PLAYER_HUD_TREND_MIN_LIFETIME
  ) {
    const lifeRate = lifeHits / lifeN;
    const recRate = recHits / recN;
    const margin = Math.max(
      PLAYER_HUD_TREND_MIN_MARGIN,
      PLAYER_HUD_TREND_RELATIVE_MARGIN * lifeRate
    );
    if (recRate - lifeRate >= margin - 1e-12) trend = 'up';
    else if (lifeRate - recRate >= margin - 1e-12) trend = 'down';
  }
  return {
    stat: {
      id: s.id,
      label: s[label],
      pct: rate === null ? null : pct1(rate),
      n: Math.round(lifeN),
      tone: rate !== null && prior !== null && n > 0 ? toneOf(rate, prior) : null,
      trend,
      mid: prior === null ? null : pct1(prior),
    },
    rate,
    prior,
    k: priorDen > 0 && everyPartHasPrior ? priorDen : HUD_DEFAULT_K,
  };
}

/**
 * One display statistic of one profile; null when the profile cannot hold it (an exact-counter statistic on a
 * profile built before the counters existed).
 */
export function buildPlayerHudStat(
  profile: OpponentHudProfile,
  priors: HudPriors,
  s: PlayerHudStatSpec,
  at: number,
  label: 'label' | 'title' = 'label'
): PlayerHudStat | null {
  return buildPlayerHudStatDetail(profile, priors, s, at, label)?.stat ?? null;
}

/** The registry entry of a display statistic id (undefined: no such statistic). */
export function playerHudStatSpec(id: string): PlayerHudStatSpec | undefined {
  return SPEC_BY_ID.get(id);
}

/** The population prior and weight of one registry statistic (prior null: the population has none). */
export function playerHudPriorOf(
  priors: HudPriors,
  stat: string | undefined
): { prior: number | null; k: number } {
  return priorOf(priors, stat);
}

/**
 * One display statistic from RAW LIFETIME COUNTS (the format and versus profiles: plain integers, no recency
 * layer, so the trend is always null). The same rule as above. With a population prior for `priorStat`:
 * rate = (hits + k * p0) / (n + k), the tone judged against p0 and `mid` set to it. With none: the raw hits / n, and
 * only when n is at least PLAYER_HUD_RAW_RATE_MIN_N; below that the rate is null and n is still sent, so one shove
 * in one opportunity never prints as 100%. Tone and mid are null without a prior.
 */
export function buildPlayerHudCountStat(
  id: string,
  label: string,
  opportunities: number,
  hits: number,
  priors: HudPriors,
  priorStat?: string
): PlayerHudStat {
  const n = Number.isFinite(opportunities) ? Math.max(0, Math.round(opportunities)) : 0;
  const h = Number.isFinite(hits) ? Math.min(n, Math.max(0, Math.round(hits))) : 0;
  const { prior, k } = priorOf(priors, priorStat);
  const rate =
    prior !== null ? (h + k * prior) / (n + k) : n >= PLAYER_HUD_RAW_RATE_MIN_N ? h / n : null;
  return {
    id,
    label,
    pct: rate === null ? null : pct1(rate),
    n,
    tone: rate !== null && prior !== null && n > 0 ? toneOf(rate, prior) : null,
    trend: null,
    mid: prior === null ? null : pct1(prior),
  };
}

/** Round a rate to the percent, one decimal, the packet prints. */
export function playerHudPct(rate: number): number {
  return pct1(rate);
}
/** Where a rate sits against a population prior (the tone rule in the header). */
export function playerHudTone(rate: number, prior: number): PlayerHudTone {
  return toneOf(rate, prior);
}

/** The seat plate of one player. */
export function buildPlayerHudSeat(
  profile: OpponentHudProfile,
  priors: HudPriors,
  format: PlayerHudFormat,
  at: number
): PlayerHudSeat {
  const plate: PlayerHudStat[] = [];
  for (const id of playerHudPlateIds(profile.family, format)) {
    const stat = buildPlayerHudStat(profile, priors, spec(id), at);
    if (stat) plate.push(stat);
  }
  const hands = Math.max(0, Math.round(profile.hands));
  return { hands, confidence: playerHudConfidence(hands), plate };
}

const PREFLOP_IDS = [
  'vpip',
  'pfr',
  'threeBet',
  'foldTo3Bet',
  'fourBet',
  'open',
  'limp',
  'coldCall',
  'blindFoldToRaise',
] as const;
const POSTFLOP_IDS = [
  'cbetFlop',
  'barrelTurn',
  'barrelRiver',
  'foldToCbetFlop',
  'callCbetFlop',
  'raiseCbetFlop',
] as const;
const SHOWDOWN_IDS = ['wtsd', 'wsd'] as const;

/**
 * The popup of one player: Preflop (the table-size split after the unsplit statistics), Postflop (continuation
 * bet, barrels, his answers to a continuation bet overall and by size, aggression), Showdown and Position. The
 * same groups for every format. A statistic the profile cannot hold is left out; a group left empty is left out.
 */
export function buildPlayerHudGroups(
  profile: OpponentHudProfile,
  priors: HudPriors,
  format: PlayerHudFormat,
  at: number
): PlayerHudGroup[] {
  void format;
  const many = (specs: readonly PlayerHudStatSpec[], needsEvidence: boolean): PlayerHudStat[] => {
    const out: PlayerHudStat[] = [];
    for (const s of specs) {
      const stat = buildPlayerHudStat(profile, priors, s, at, 'title');
      if (stat && (!needsEvidence || stat.n > 0)) out.push(stat);
    }
    return out;
  };
  const groups: PlayerHudGroup[] = [
    {
      id: 'preflop',
      label: 'Preflop',
      stats: [...many(PREFLOP_IDS.map(spec), false), ...many(TABLE_SIZE_SPECS, true)],
    },
    {
      id: 'postflop',
      label: 'Postflop',
      stats: [
        ...many(POSTFLOP_IDS.map(spec), false),
        ...many(CBR_SIZE_SPECS, true),
        ...many([spec('af')], false),
      ],
    },
    { id: 'showdown', label: 'Showdown', stats: many(SHOWDOWN_IDS.map(spec), false) },
    { id: 'position', label: 'Position', stats: many(POSITION_SPECS, true) },
  ];
  return groups.filter((g) => g.stats.length > 0);
}
