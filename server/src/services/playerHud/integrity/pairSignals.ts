/**
 * INTEGRITY SIGNALS: THE PAIR (2026-12-03, lane INTEGRITY-SIGNALS). Owner-approved addition to the Smarter HUD
 * work: reuse the public per-player counts that already exist to help the platform's integrity review spot soft
 * play, pairs that get out of each other's way, and one-directional results between two accounts.
 *
 * PURE AND READ-ONLY. Counts in, signals out. No database, no clock, no random source, no write, no log line. Its one
 * caller is the observe-only integrity feed, through server/src/integrity/PublicCountReview.ts
 * (docs/player-hud/INTEGRITY.md).
 *
 * ONE FORMULA FOR EVERY ACCOUNT. The inputs are counts. There is no input that says what an account is, and none may
 * be added: every pair of accounts on the platform is measured by the same arithmetic.
 *
 * PUBLIC COUNTS ONLY. The inputs are the versus counters (PlayerHudVersusProfile.ts) and the lifetime public
 * profile's counts (OpponentHudProfile.ts). Both are built from public actions; nothing dealt face down is read
 * here or upstream of here.
 *
 * FOR OPERATORS ONLY. A signal is a reason for a person to look at a pair. It is not a finding, it takes no action,
 * and it must never be shown to players or placed in any packet a table client receives.
 *
 * THE INPUT, FOR TWO PLAYERS `a` AND `b`:
 *
 *   a.versus   how A has played against B: the counters `c` of the versus profile whose viewer is B and whose
 *              opponent is A (that profile records the OPPONENT's play in hands the viewer was dealt into).
 *              Null when that profile does not exist (versus profiles are kept only for viewers who hold HUD
 *              access, so one or both directions are often missing).
 *   a.field    A's lifetime counts against everybody, B included: 3-bet, fold to 3-bet, flop continuation bet,
 *              fold to a flop continuation bet, and showdowns [went, won].
 *   b.versus, b.field   the same, the other way round.
 *
 * "AGAINST EVERYONE ELSE" is the field count minus the pair count, opportunity for opportunity (both are counts of
 * the same public event), never below zero.
 *
 * THE SIGNALS (each is evaluated for A toward B and for B toward A, except the showdown one):
 *
 *   softPlay.threeBet       A 3-bets B's opens far less often than A 3-bets everyone else's.
 *   softPlay.cbet           A continuation-bets into B far less often than A does into everyone else.
 *   foldAnomaly.foldTo3Bet  A folds to B's 3-bets far more, or far less, often than to everyone else's.
 *   foldAnomaly.foldToCbet  A folds to B's flop continuation bets far more, or far less, often than to everyone
 *                           else's.
 *   showdownFlow            One of the two wins nearly every showdown the two decide between them, and the other
 *                           wins far fewer showdowns against this one player than against everyone else. A count of
 *                           showdowns, not of chips: a proxy for one-directional flow.
 *
 * Every signal has three outcomes: `thin` (not enough of a sample to say anything: the default), `quiet` (enough of
 * a sample, nothing unusual) and `fires`. Thresholds are PAIR_THRESHOLDS below; every gate that compares two rates
 * is integer cross-multiplication, so a boundary is exact.
 */
import { HUD_CBR_SIZES } from '../../../engine/opponentHud/OpponentHudProfile.js';
import type { PlayerHudVersusKey, PlayerHudVersusProfile } from '../PlayerHudVersusProfile.js';
import { binomialLowerTail, binomialUpperTail, oneIn, percent } from './tailMath.js';

/** [opportunities, hits] */
export type IntegrityCount = readonly [number, number];

export const PAIR_THRESHOLDS = Object.freeze({
  /** opportunities one player must have had against the other before a soft-play or fold signal is evaluated */
  minPairOpportunities: 30,
  /** opportunities the same player must have had against everyone else, for the comparison rate */
  minRestOpportunities: 200,
  /** soft play: the rate against the partner must be at most this fraction of the rate against everyone else */
  softPlayRatio: Object.freeze([1, 2] as const),
  /** fold anomaly, and the showdown comparison: the two rates must differ by at least this many parts of one */
  rateGap: Object.freeze([1, 4] as const),
  /** showdowns the two must have decided between them */
  minPairShowdowns: 20,
  /** showdowns the losing side must have reached against everyone else */
  minRestShowdowns: 100,
  /** the winning side's share of the showdowns the two decided */
  showdownShare: Object.freeze([4, 5] as const),
  /** the chance bound every signal must also clear: a result this lopsided would arise by chance less often */
  chance: 0.001,
});

export interface PairFieldCounts {
  /** pf.3bet: [first decisions facing exactly one raise, raised] */
  threeBet: IntegrityCount | null;
  /** pf.f3bet: [opened and was 3-bet, folded] */
  foldTo3Bet: IntegrityCount | null;
  /** f.cbet: [was the preflop aggressor on an unopened flop, bet] */
  cbet: IntegrityCount | null;
  /** f.cbr.*: [faced a flop continuation bet, folded] */
  foldToCbet: IntegrityCount | null;
  /** sd.wsd: [went to showdown, won] */
  showdown: IntegrityCount | null;
}

export type PairVersusCounts = Readonly<Partial<Record<PlayerHudVersusKey, IntegrityCount>>>;

export interface PairSide {
  field: PairFieldCounts;
  versus: PairVersusCounts | null;
}

export interface PairSignalInput {
  a: PairSide;
  b: PairSide;
}

export type PairSignalId =
  | 'softPlay.threeBet'
  | 'softPlay.cbet'
  | 'foldAnomaly.foldTo3Bet'
  | 'foldAnomaly.foldToCbet'
  | 'showdownFlow';
export type PairSignalStatus = 'fires' | 'quiet' | 'thin';
export type PairMember = 'a' | 'b';

export interface PairSignal {
  id: PairSignalId;
  status: PairSignalStatus;
  /** 0 unless the signal fires; then 0.5 to 1 (how far past its threshold the rates are) */
  score: number;
  /** whose play the counts describe (showdownFlow: the side that keeps losing); null when it cannot be said */
  actor: PairMember | null;
  /** the counts behind the signal, flat, so an operator page can print them */
  counts: Readonly<Record<string, number>>;
  /** the probability that chance alone gives a result at least this lopsided; null when it was not computed */
  chance: number | null;
  /** plain English, one or two sentences */
  reason: string;
}

export interface PairSignalResult {
  signals: PairSignal[];
  fired: PairSignal[];
  /** the strongest fired score, 0 when none fired */
  score: number;
  /** a soft-play signal fired in BOTH directions (each goes easy on the other) */
  mutualSoftPlay: boolean;
  /** hands both were dealt into, from whichever versus record holds more; null when neither exists */
  handsTogether: number | null;
}

const LABEL: Record<PairMember, string> = { a: 'Player A', b: 'Player B' };
const other = (m: PairMember): PairMember => (m === 'a' ? 'b' : 'a');

function count(x: IntegrityCount | null | undefined): [number, number] | null {
  if (!Array.isArray(x) || x.length !== 2) return null;
  const [n, hits] = x as readonly [number, number];
  if (!Number.isInteger(n) || !Number.isInteger(hits) || n < 0 || hits < 0 || hits > n) return null;
  return [n, hits];
}

/** field minus pair, opportunity for opportunity, never below zero and never more hits than opportunities */
function rest(field: [number, number], pair: [number, number]): [number, number] {
  const n = Math.max(0, field[0] - pair[0]);
  return [n, Math.max(0, Math.min(n, field[1] - pair[1]))];
}

const thin = (
  id: PairSignalId,
  actor: PairMember | null,
  counts: Record<string, number>,
  reason: string
): PairSignal => ({ id, status: 'thin', score: 0, actor, counts, chance: null, reason });

interface RateSpec {
  id: PairSignalId;
  key: 'threeBet' | 'foldTo3Bet' | 'cbet' | 'foldToCbet';
  /** "<actor> <did> <partner's> <what>" */
  did: string;
  what: string;
}

const SOFT_PLAY: readonly RateSpec[] = [
  { id: 'softPlay.threeBet', key: 'threeBet', did: '3-bet', what: 'opens' },
  { id: 'softPlay.cbet', key: 'cbet', did: 'continuation-bet into', what: 'on the flop' },
];
const FOLD_ANOMALY: readonly RateSpec[] = [
  { id: 'foldAnomaly.foldTo3Bet', key: 'foldTo3Bet', did: 'folded to', what: '3-bets' },
  {
    id: 'foldAnomaly.foldToCbet',
    key: 'foldToCbet',
    did: 'folded to',
    what: 'flop continuation bets',
  },
];

function phrase(spec: RateSpec, actor: PairMember): string {
  const partner = LABEL[other(actor)];
  return spec.key === 'cbet'
    ? `${LABEL[actor]} ${spec.did} ${partner} ${spec.what}`
    : `${LABEL[actor]} ${spec.did} ${partner}'s ${spec.what}`;
}

/** the two samples of one comparison, or the thin signal that says which one is missing */
function samples(
  spec: RateSpec,
  actor: PairMember,
  side: PairSide
):
  | { pair: [number, number]; others: [number, number]; counts: Record<string, number> }
  | PairSignal {
  const t = PAIR_THRESHOLDS;
  if (!side.versus)
    return thin(
      spec.id,
      actor,
      {},
      `No head-to-head record of ${LABEL[actor]}'s play against ${LABEL[other(actor)]} exists.`
    );
  const pair = count(side.versus[spec.key]) ?? [0, 0];
  const field = count(side.field[spec.key]);
  const others = field ? rest(field, pair) : ([0, 0] as [number, number]);
  const counts = {
    pairOpportunities: pair[0],
    pairHits: pair[1],
    restOpportunities: others[0],
    restHits: others[1],
  };
  if (pair[0] < t.minPairOpportunities)
    return thin(
      spec.id,
      actor,
      counts,
      `Thin sample: ${pair[0]} chances against ${LABEL[other(actor)]} (${t.minPairOpportunities} needed).`
    );
  if (others[0] < t.minRestOpportunities)
    return thin(
      spec.id,
      actor,
      counts,
      `Thin sample: ${others[0]} chances against everyone else (${t.minRestOpportunities} needed).`
    );
  return { pair, others, counts };
}

function softPlay(spec: RateSpec, actor: PairMember, side: PairSide): PairSignal {
  const s = samples(spec, actor, side);
  if ('status' in s) return s;
  const t = PAIR_THRESHOLDS;
  const [n, hits] = s.pair;
  const [restN, restHits] = s.others;
  const [num, den] = t.softPlayRatio;
  const lowEnough = restHits > 0 && hits * restN * den <= num * restHits * n;
  const chance = binomialLowerTail(hits, n, restHits / restN);
  const fires = lowEnough && chance <= t.chance;
  const said = `${phrase(spec, actor)} ${hits} times in ${n} chances (${percent(hits, n)}), against ${restHits} in ${restN} (${percent(restHits, restN)}) versus everyone else.`;
  return {
    id: spec.id,
    status: fires ? 'fires' : 'quiet',
    score: fires ? 1 - (hits * restN) / (restHits * n) : 0,
    actor,
    counts: s.counts,
    chance,
    reason: fires
      ? `${said} If ${LABEL[actor]} treated ${LABEL[other(actor)]} like everyone else, a count this low would arise ${oneIn(chance)}.`
      : `${said} Not far enough below the usual rate to stand out.`,
  };
}

function foldAnomaly(spec: RateSpec, actor: PairMember, side: PairSide): PairSignal {
  const s = samples(spec, actor, side);
  if ('status' in s) return s;
  const t = PAIR_THRESHOLDS;
  const [n, hits] = s.pair;
  const [restN, restHits] = s.others;
  const [num, den] = t.rateGap;
  const cross = hits * restN - restHits * n; // > 0: folds MORE to the partner
  const wide = Math.abs(cross) * den >= num * n * restN;
  const more = cross > 0;
  const p = restHits / restN;
  // two-sided: each tail gets half of the bound
  const chance = more ? binomialUpperTail(hits, n, p) : binomialLowerTail(hits, n, p);
  const fires = wide && chance <= t.chance / 2;
  const gap = Math.abs(hits / n - p);
  const said = `${phrase(spec, actor)} ${hits} times in ${n} chances (${percent(hits, n)}), against ${restHits} in ${restN} (${percent(restHits, restN)}) versus everyone else.`;
  return {
    id: spec.id,
    status: fires ? 'fires' : 'quiet',
    score: fires ? Math.min(1, gap / 0.5) : 0,
    actor,
    counts: {
      ...s.counts,
      foldsMore: fires ? (more ? 1 : 0) : 0,
      foldsFewer: fires ? (more ? 0 : 1) : 0,
    },
    chance,
    reason: fires
      ? `${said} ${LABEL[actor]} folds ${more ? 'much more' : 'much less'} often to ${LABEL[other(actor)]} than to everyone else; a gap this wide would arise by chance ${oneIn(chance)}.`
      : `${said} Not far enough from the usual rate to stand out.`,
  };
}

/** the showdowns between the two: [showdowns, A won, B won], from the versus record that holds more of them */
function pairShowdowns(input: PairSignalInput): [number, number, number] | null {
  let best: [number, number, number] | null = null;
  for (const m of ['a', 'b'] as const) {
    const v = input[m].versus;
    if (!v) continue;
    // this record describes m as the opponent: showdownWon = m won, showdownLost = the other won
    const won = count(v.showdownWon);
    const lost = count(v.showdownLost);
    if (!won || !lost || won[0] !== lost[0]) continue;
    const row: [number, number, number] =
      m === 'a' ? [won[0], won[1], lost[1]] : [won[0], lost[1], won[1]];
    if (!best || row[0] > best[0]) best = row;
  }
  return best;
}

function showdownFlow(input: PairSignalInput): PairSignal {
  const id = 'showdownFlow' as const;
  const t = PAIR_THRESHOLDS;
  const sd = pairShowdowns(input);
  if (!sd) return thin(id, null, {}, 'No head-to-head showdown record exists for this pair.');
  const [n, wonA, wonB] = sd;
  const decided = wonA + wonB;
  const base = { showdowns: n, wonByA: wonA, wonByB: wonB };
  if (n < t.minPairShowdowns || decided < t.minPairShowdowns)
    return thin(
      id,
      null,
      base,
      `Thin sample: ${n} showdowns between the two, ${decided} won by one of them (${t.minPairShowdowns} needed).`
    );
  const loser: PairMember = wonA >= wonB ? 'b' : 'a';
  const winner = other(loser);
  const winnerWon = Math.max(wonA, wonB);
  const loserWon = Math.min(wonA, wonB);
  const field = count(input[loser].field.showdown);
  const others = field ? rest(field, [n, loserWon]) : ([0, 0] as [number, number]);
  const counts = { ...base, loserRestShowdowns: others[0], loserRestWon: others[1] };
  if (others[0] < t.minRestShowdowns)
    return thin(
      id,
      loser,
      counts,
      `Thin sample: ${LABEL[loser]} has ${others[0]} showdowns against everyone else (${t.minRestShowdowns} needed).`
    );
  const [shareNum, shareDen] = t.showdownShare;
  const lopsided = winnerWon * shareDen >= shareNum * decided;
  const [gapNum, gapDen] = t.rateGap;
  const below = (others[1] * n - loserWon * others[0]) * gapDen >= gapNum * n * others[0];
  const chance = binomialUpperTail(winnerWon, decided, 0.5);
  const fires = lopsided && below && chance <= t.chance;
  const said = `${LABEL[winner]} won ${winnerWon} of the ${decided} showdowns the two decided between them (${percent(winnerWon, decided)}). ${LABEL[loser]} won ${loserWon} of ${n} showdowns against ${LABEL[winner]} (${percent(loserWon, n)}), against ${others[1]} of ${others[0]} (${percent(others[1], others[0])}) versus everyone else.`;
  return {
    id,
    status: fires ? 'fires' : 'quiet',
    score: fires ? (2 * winnerWon) / decided - 1 : 0,
    actor: loser,
    counts,
    chance,
    reason: fires
      ? `${said} Between two evenly matched players a split this one-sided would arise ${oneIn(chance)}. This counts showdowns, not chips.`
      : `${said} Not one-sided enough to stand out.`,
  };
}

function handsTogether(input: PairSignalInput): number | null {
  let best: number | null = null;
  for (const m of ['a', 'b'] as const) {
    const c = count(input[m].versus?.hands);
    if (c && (best === null || c[0] > best)) best = c[0];
  }
  return best;
}

/** Every pair signal for two players. Pure: the same counts always give the same result. */
export function evaluatePairSignals(input: PairSignalInput): PairSignalResult {
  const signals: PairSignal[] = [];
  for (const actor of ['a', 'b'] as const) {
    for (const spec of SOFT_PLAY) signals.push(softPlay(spec, actor, input[actor]));
    for (const spec of FOLD_ANOMALY) signals.push(foldAnomaly(spec, actor, input[actor]));
  }
  signals.push(showdownFlow(input));
  const fired = signals.filter((s) => s.status === 'fires');
  const softBy = (m: PairMember) =>
    fired.some((s) => s.actor === m && (s.id === 'softPlay.threeBet' || s.id === 'softPlay.cbet'));
  return {
    signals,
    fired,
    score: fired.reduce((max, s) => Math.max(max, s.score), 0),
    mutualSoftPlay: softBy('a') && softBy('b'),
    handsTogether: handsTogether(input),
  };
}

/**
 * The field counts of one player from the lifetime public profile's two count maps (`life`, `xc`). A statistic the
 * profile does not hold reads as null (so its signals stay thin), never as zero.
 */
export function pairFieldCounts(
  life: Readonly<Record<string, IntegrityCount>>,
  exact: Readonly<Record<string, number>> | null | undefined
): PairFieldCounts {
  let foldToCbet: IntegrityCount | null = null;
  if (exact) {
    let n = 0;
    let folds = 0;
    for (const players of ['hu', 'mw'])
      for (const size of HUD_CBR_SIZES) {
        n += exact[`f.cbr.${players}.${size}.opps`] ?? 0;
        folds += exact[`f.cbr.${players}.${size}.fold`] ?? 0;
      }
    foldToCbet = [n, folds];
  }
  return {
    threeBet: life['pf.3bet'] ?? null,
    foldTo3Bet: life['pf.f3bet'] ?? null,
    cbet: life['f.cbet'] ?? null,
    foldToCbet,
    showdown: life['sd.wsd'] ?? null,
  };
}

/**
 * The versus counters that describe `player`'s play against `partner`, from a versus profile: the one whose
 * OPPONENT is `player` and whose VIEWER is `partner`. Null for any other profile (so a profile passed the wrong way
 * round can never be read as the opposite direction), and null for none.
 */
export function pairVersusCounts(
  player: string,
  partner: string,
  profile: Pick<PlayerHudVersusProfile, 'viewer' | 'opponent' | 'c'> | null | undefined
): PairVersusCounts | null {
  if (!profile || profile.opponent !== player || profile.viewer !== partner) return null;
  return profile.c as PairVersusCounts;
}

/**
 * The fired signals in the shape the existing detectors use for a flag's reasons ({ code, detail, weight }), so a
 * later wiring can append them to a review flag without translating anything.
 */
export function pairSignalReasons(
  result: PairSignalResult
): Array<{ code: string; detail: string; weight: number }> {
  return result.fired.map((s) => ({
    code: s.actor ? `${s.id}.${s.actor}` : s.id,
    detail: s.reason,
    weight: s.score,
  }));
}
