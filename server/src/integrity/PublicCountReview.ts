/**
 * PUBLIC-COUNT REVIEW (2026-12-03, lane INTEGRITY-WIRE): the wiring of the pure pair and one-account signals
 * (services/playerHud/integrity/pairSignals.ts, soloSignals.ts) into the observe-only integrity feed
 * (IntegrityFeed.analyzeAsync). Documented in docs/player-hud/INTEGRITY.md.
 *
 * WHAT IT DOES. Once per background analysis pass of the feed, and only while the Smarter HUD is recording, it takes
 * the pairs the feed already built from its window of hands, reads the counts those two accounts already have in
 * engine memory (the lifetime public profile and the head-to-head record), runs the pure signals and hands back:
 *   - per pair that FIRED, the reasons in the feed's own { code, detail, weight } shape, which
 *     CollusionDetector.scoreCollusionPairs appends to that pair's review flag;
 *   - per account whose one-account signal says REVIEW, one review flag of type `play_pattern`;
 *   - the coverage of the pass (how many pairs had no record, were too thin to judge, were judged and quiet).
 *
 * THE RULES IT IS HELD TO (services/playerHud/integrity/integritySignalsTakeCountsOnly.law.test.ts, rule 6,
 * and PublicCountReview.test.ts):
 *   OPERATORS ONLY. The result goes to the feed and nowhere else. No handler, transport or player HUD source may
 *     import this file, and the feed's one consumer in the engine calls a function that returns nothing.
 *   ONE FORMULA FOR EVERY ACCOUNT. The inputs are two account ids and the counts read for them. Nothing here takes,
 *     reads or branches on what an account is, and no pair is left out for who is in it.
 *   OBSERVE ONLY. It writes nothing: no database call, no seat or money row, no table, no timer, no scheduled job.
 *     It restricts, removes, pays and blocks nobody.
 *   ZERO COST WHEN THE HUD IS NOT RECORDING. `active()` is one call of the reader's switch; false, nothing else runs.
 *   BOUNDED COST WHEN IT IS. A pair (and an account) is looked at once per PUBLIC_COUNT_REVIEW.recheckMs; one with no
 *     record in memory is looked up again after noRecordRecheckMs (the look-up is a few map reads). One pass looks at
 *     no more than maxPairsPerPass pairs and maxAccountsPerPass accounts and yields the event loop every `chunk`
 *     evaluations. It runs inside the feed's detached background scan, never on the settlement call stack.
 *   NEVER THROWS. Every reader call and every evaluation is caught and counted; a failure yields no finding.
 *   THIN IS NEVER CLEAR. Nothing is emitted for a pair or an account that did not fire: no "clear", no "quiet" row.
 *     A fired pair names the signals that could not be judged for lack of data, and the coverage says how many
 *     pairs were never judged at all. Head-to-head records exist only for viewers who hold HUD access.
 */
import { HUD_FAMILIES, type HudFamily } from '../engine/opponentHud/OpponentHudProfile.js';
import {
  PLAYER_HUD_VERSUS_KEYS,
  type PlayerHudVersusKey,
} from '../services/playerHud/PlayerHudVersusProfile.js';
import {
  evaluatePairSignals,
  pairFieldCounts,
  type IntegrityCount,
  type PairFieldCounts,
  type PairSignal,
  type PairVersusCounts,
} from '../services/playerHud/integrity/pairSignals.js';
import { evaluateSoloSignals } from '../services/playerHud/integrity/soloSignals.js';
import { type FlagReason, type IntegrityFlag, severityFromScore } from './types.js';

/** every reason code this wiring emits starts with this (the feed prints the reasons of such codes in full) */
export const PUBLIC_COUNT_REASON_PREFIX = 'publicCounts.' as const;
/** the reason that lists what could not be judged; its weight is 0 */
export const PUBLIC_COUNT_NOT_JUDGED = `${PUBLIC_COUNT_REASON_PREFIX}notJudged` as const;
/** the flag type of the one-account review: names the observation (a pattern of play), never a cause */
export const PUBLIC_COUNT_ACCOUNT_FLAG = 'play_pattern' as const;

export const PUBLIC_COUNT_REVIEW = Object.freeze({
  /** a pair, or an account, that was evaluated is not looked at again for this long */
  recheckMs: 6 * 60 * 60_000,
  /** one with no record in engine memory is looked up again after this long (a look-up is a few map reads) */
  noRecordRecheckMs: 30 * 60_000,
  /** pairs looked at in one analysis pass, at most; the rest wait for the next pass */
  maxPairsPerPass: 5_000,
  /** accounts looked at in one analysis pass, at most */
  maxAccountsPerPass: 5_000,
  /** evaluations between two yields of the event loop */
  chunk: 200,
  /** entries skipped as recently looked at between two yields of the event loop */
  skipChunk: 5_000,
  /** remembered "looked at" times, at most; past it the oldest quarter is forgotten */
  memoryMax: 200_000,
});
export type PublicCountReviewLimits = { -readonly [K in keyof typeof PUBLIC_COUNT_REVIEW]: number };

/** one row of raw counts: `id` is `vs.<counter>` for a head-to-head row */
export interface PublicCountRow {
  id: string;
  n: number;
  hits: number;
}
/** the two count maps of an account's lifetime public profile */
export interface PublicCountLifetime {
  life: Readonly<Record<string, IntegrityCount>>;
  xc?: Readonly<Record<string, number>> | null;
}
/**
 * Where the counts are read. The engine's reader is PublicCountSources.ts; tests pass a stand-in. Every method is a
 * read of memory that is already there. No method takes anything but account ids and a game family.
 */
export interface PublicCountReader {
  /** is the Smarter HUD recording right now (false: no profile exists and nothing is to be done) */
  recording(): boolean;
  /** the lifetime public profile's counts of one account in one family; null when it is not in memory */
  lifetime(accountId: string, family: HudFamily): PublicCountLifetime | null;
  /** how `opponentId` has played against `viewerId`, as rows; null when that record is not in memory */
  versus(viewerId: string, opponentId: string, family: HudFamily): readonly PublicCountRow[] | null;
}

export interface PublicCountReviewDeps {
  now?: () => number;
  /** give the event loop one turn (tests pass a recorder) */
  yieldTurn?: () => Promise<void>;
  limits?: Partial<PublicCountReviewLimits>;
}

/** what one fired pair carries into its review flag */
export interface PublicCountPairReview {
  a: string;
  b: string;
  /** the strongest fired score, 0.5 to 1 */
  score: number;
  reasons: FlagReason[];
  /** per family that fired: every signal with its status, counts and chance figure, for an operator view */
  evidence: Array<{
    family: HudFamily;
    handsTogether: number | null;
    mutualSoftPlay: boolean;
    signals: Array<Pick<PairSignal, 'id' | 'actor' | 'status' | 'counts' | 'chance'>>;
  }>;
}

export interface PublicCountCoverage {
  /** pairs in the feed's window of hands */
  pairsInWindow: number;
  /** pairs looked at in this pass */
  pairsLookedAt: number;
  /** pairs not due (looked at inside the recheck window) */
  pairsNotDue: number;
  /** pairs due but left for the next pass by the per-pass limit */
  pairsDeferred: number;
  /** looked at, and no head-to-head record of either direction was in memory: NOT JUDGED */
  pairsNoRecord: number;
  /** looked at, a record exists, and no signal had enough of a sample: NOT JUDGED */
  pairsThin: number;
  /** looked at, at least one signal had enough of a sample, none fired */
  pairsQuiet: number;
  pairsFired: number;
  accountsLookedAt: number;
  /** no lifetime profile in memory: NOT JUDGED */
  accountsNoProfile: number;
  /** a profile exists and neither statistic had enough of a sample: NOT JUDGED */
  accountsThin: number;
  accountsQuiet: number;
  accountsReview: number;
  /** reader calls or evaluations that threw (each yields no finding) */
  errors: number;
}

export interface PublicCountPass {
  /** fired pairs by CollusionDetector.pairKey(a, b) */
  pairs: Map<string, PublicCountPairReview>;
  /** one review flag per account whose one-account signal says review */
  accountFlags: IntegrityFlag[];
  coverage: PublicCountCoverage;
}

const VERSUS_KEYS: ReadonlySet<string> = new Set(PLAYER_HUD_VERSUS_KEYS);
const NO_FIELD: PairFieldCounts = Object.freeze({
  threeBet: null,
  foldTo3Bet: null,
  cbet: null,
  foldToCbet: null,
  showdown: null,
});

function emptyCoverage(): PublicCountCoverage {
  return {
    pairsInWindow: 0,
    pairsLookedAt: 0,
    pairsNotDue: 0,
    pairsDeferred: 0,
    pairsNoRecord: 0,
    pairsThin: 0,
    pairsQuiet: 0,
    pairsFired: 0,
    accountsLookedAt: 0,
    accountsNoProfile: 0,
    accountsThin: 0,
    accountsQuiet: 0,
    accountsReview: 0,
    errors: 0,
  };
}

const sameOrder = (x: string, y: string): string => (x < y ? `${x} ${y}` : `${y} ${x}`);

/** head-to-head rows (`vs.<counter>`, n, hits) as the counter map the pair signals read; null for no record */
export function versusCountsFromRows(
  rows: readonly PublicCountRow[] | null | undefined
): PairVersusCounts | null {
  if (!Array.isArray(rows)) return null;
  const out: Partial<Record<PlayerHudVersusKey, IntegrityCount>> = {};
  for (const row of rows) {
    if (!row || typeof row.id !== 'string' || !row.id.startsWith('vs.')) continue;
    const name = row.id.slice(3);
    if (!VERSUS_KEYS.has(name)) continue;
    out[name as PlayerHudVersusKey] = [row.n, row.hits];
  }
  return out;
}

const who = (actor: 'a' | 'b' | null): string =>
  actor === 'a' ? ' (Player A)' : actor === 'b' ? ' (Player B)' : '';

export class PublicCountReview {
  private readonly limits: PublicCountReviewLimits;
  private readonly now: () => number;
  private readonly yieldTurn: () => Promise<void>;
  /** key -> [time last looked at, was there a record]; insertion order is oldest first */
  private readonly lookedAt = new Map<string, readonly [number, boolean]>();
  /** the coverage of the last pass that ran (diagnostics) */
  private last: PublicCountCoverage | null = null;

  constructor(
    private readonly reader: PublicCountReader,
    deps: PublicCountReviewDeps = {}
  ) {
    this.limits = { ...PUBLIC_COUNT_REVIEW, ...(deps.limits ?? {}) };
    this.now = deps.now ?? (() => Date.now());
    this.yieldTurn =
      deps.yieldTurn ??
      (() =>
        new Promise<void>((resolve) => {
          setImmediate(resolve);
        }));
  }

  /** Is there anything to do: the HUD is recording. One call; never throws. */
  active(): boolean {
    try {
      return this.reader.recording() === true;
    } catch {
      return false;
    }
  }

  /** The coverage of the last pass that ran; null before the first. */
  lastCoverage(): PublicCountCoverage | null {
    return this.last;
  }

  /** How many "looked at" times are remembered (diagnostics). */
  remembered(): number {
    return this.lookedAt.size;
  }

  private due(key: string, at: number): boolean {
    const seen = this.lookedAt.get(key);
    if (!seen) return true;
    const age = at - seen[0];
    if (!(age >= 0)) return true;
    return age >= (seen[1] ? this.limits.recheckMs : this.limits.noRecordRecheckMs);
  }

  private remember(key: string, at: number, hadRecord: boolean): void {
    this.lookedAt.delete(key);
    this.lookedAt.set(key, [at, hadRecord]);
    if (this.lookedAt.size <= this.limits.memoryMax) return;
    const keep = Math.floor(this.limits.memoryMax * 0.75);
    for (const old of this.lookedAt.keys()) {
      if (this.lookedAt.size <= keep) break;
      this.lookedAt.delete(old);
    }
  }

  private field(accountId: string, family: HudFamily): PairFieldCounts {
    const profile = this.reader.lifetime(accountId, family);
    return profile && profile.life ? pairFieldCounts(profile.life, profile.xc) : NO_FIELD;
  }

  /** every family of one pair; returns the fired review (or null) and what the pair's coverage is */
  private pair(
    a: string,
    b: string
  ): { review: PublicCountPairReview | null; outcome: 'noRecord' | 'thin' | 'quiet' | 'fired' } {
    let anyRecord = false;
    let anyJudged = false;
    let review: PublicCountPairReview | null = null;
    for (const family of HUD_FAMILIES) {
      // how A has played against B is the record whose viewer is B and whose opponent is A
      const versusA = versusCountsFromRows(this.reader.versus(b, a, family));
      const versusB = versusCountsFromRows(this.reader.versus(a, b, family));
      if (!versusA && !versusB) continue;
      anyRecord = true;
      const result = evaluatePairSignals({
        a: { field: this.field(a, family), versus: versusA },
        b: { field: this.field(b, family), versus: versusB },
      });
      if (result.signals.some((s) => s.status !== 'thin')) anyJudged = true;
      if (result.fired.length === 0) continue;
      review ??= { a, b, score: 0, reasons: [], evidence: [] };
      review.score = Math.max(review.score, result.score);
      const names = `Player A = ${a}, Player B = ${b}, game ${family}.`;
      for (const s of result.fired)
        review.reasons.push({
          code: `${PUBLIC_COUNT_REASON_PREFIX}${family}.${s.actor ? `${s.id}.${s.actor}` : s.id}`,
          detail: `${names} ${s.reason}`,
          weight: s.score,
        });
      if (result.mutualSoftPlay)
        review.reasons.push({
          code: `${PUBLIC_COUNT_REASON_PREFIX}${family}.mutualSoftPlay`,
          detail: `${names} Each of the two goes easy on the other. Two players who know each other and avoid big pots together look exactly like this.`,
          weight: 0,
        });
      const thin = result.signals.filter((s) => s.status === 'thin');
      if (thin.length > 0)
        review.reasons.push({
          code: `${PUBLIC_COUNT_NOT_JUDGED}.${family}`,
          detail: `${names} Too little data to judge: ${thin
            .map((s) => `${s.id}${who(s.actor)}`)
            .join(', ')}. Not judged is not cleared.`,
          weight: 0,
        });
      review.evidence.push({
        family,
        handsTogether: result.handsTogether,
        mutualSoftPlay: result.mutualSoftPlay,
        signals: result.signals.map((s) => ({
          id: s.id,
          actor: s.actor,
          status: s.status,
          counts: s.counts,
          chance: s.chance,
        })),
      });
    }
    return {
      review,
      outcome: review ? 'fired' : !anyRecord ? 'noRecord' : anyJudged ? 'quiet' : 'thin',
    };
  }

  /** every family of one account; returns its review flag (or null) and what the account's coverage is */
  private account(accountId: string): {
    flag: IntegrityFlag | null;
    outcome: 'noProfile' | 'thin' | 'quiet' | 'review';
  } {
    let anyProfile = false;
    let anyJudged = false;
    let score = 0;
    let hands = 0;
    const reasons: FlagReason[] = [];
    const evidence: Array<Record<string, unknown>> = [];
    for (const family of HUD_FAMILIES) {
      const profile = this.reader.lifetime(accountId, family);
      if (!profile || !profile.life) continue;
      anyProfile = true;
      const result = evaluateSoloSignals(profile.life);
      if (result.signals.some((s) => s.status !== 'thin')) anyJudged = true;
      if (!result.review) continue;
      score = Math.max(score, result.score);
      for (const s of result.signals) {
        if (s.status !== 'review') continue;
        hands = Math.max(hands, s.counts.n ?? 0);
        reasons.push({
          code: `${PUBLIC_COUNT_REASON_PREFIX}${family}.${s.id}`,
          detail: `Account ${accountId}, game ${family}. ${s.reason}`,
          weight: s.score,
        });
      }
      evidence.push({
        family,
        signals: result.signals.map((s) => ({
          id: s.id,
          status: s.status,
          statistic: s.statistic,
          chance: s.chance,
          counts: s.counts,
        })),
      });
    }
    if (reasons.length === 0)
      return { flag: null, outcome: !anyProfile ? 'noProfile' : anyJudged ? 'quiet' : 'thin' };
    return {
      outcome: 'review',
      flag: {
        type: PUBLIC_COUNT_ACCOUNT_FLAG,
        userIds: [accountId],
        score,
        severity: severityFromScore(score),
        reasons,
        handsAnalyzed: hands,
        evidence: { publicCounts: evidence },
      },
    };
  }

  /**
   * One pass over the feed's pairs. Null when the HUD is not recording (nothing was read). Never throws. `stopped`
   * is asked between chunks (the feed was disposed): true ends the pass with what it has.
   */
  async review(
    pairs: Iterable<{ a: string; b: string }>,
    stopped: () => boolean = () => false
  ): Promise<PublicCountPass | null> {
    if (!this.active()) return null;
    const pass: PublicCountPass = { pairs: new Map(), accountFlags: [], coverage: emptyCoverage() };
    const c = pass.coverage;
    try {
      const at = this.now();
      const accounts = new Set<string>();
      let evaluated = 0;
      let skipped = 0;
      const breathe = async (): Promise<boolean> => {
        if (evaluated >= this.limits.chunk || skipped >= this.limits.skipChunk) {
          evaluated = 0;
          skipped = 0;
          await this.yieldTurn();
        }
        return stopped() || !this.active();
      };
      for (const p of pairs) {
        c.pairsInWindow += 1;
        if (!p || typeof p.a !== 'string' || typeof p.b !== 'string' || !p.a || !p.b || p.a === p.b)
          continue;
        accounts.add(p.a);
        accounts.add(p.b);
        const key = sameOrder(p.a, p.b);
        if (!this.due(`p ${key}`, at)) {
          c.pairsNotDue += 1;
          skipped += 1;
        } else if (c.pairsLookedAt >= this.limits.maxPairsPerPass) {
          c.pairsDeferred += 1;
          skipped += 1;
        } else {
          c.pairsLookedAt += 1;
          evaluated += 1;
          const [a, b] = p.a < p.b ? [p.a, p.b] : [p.b, p.a];
          try {
            const { review, outcome } = this.pair(a, b);
            this.remember(`p ${key}`, at, outcome !== 'noRecord');
            if (outcome === 'noRecord') c.pairsNoRecord += 1;
            else if (outcome === 'thin') c.pairsThin += 1;
            else if (outcome === 'quiet') c.pairsQuiet += 1;
            else c.pairsFired += 1;
            if (review) pass.pairs.set(key, review);
          } catch {
            c.errors += 1;
            this.remember(`p ${key}`, at, false);
          }
        }
        if (await breathe()) return this.finish(pass);
      }
      for (const accountId of accounts) {
        if (!this.due(`u ${accountId}`, at)) {
          skipped += 1;
        } else if (c.accountsLookedAt >= this.limits.maxAccountsPerPass) {
          skipped += 1;
        } else {
          c.accountsLookedAt += 1;
          evaluated += 1;
          try {
            const { flag, outcome } = this.account(accountId);
            this.remember(`u ${accountId}`, at, outcome !== 'noProfile');
            if (outcome === 'noProfile') c.accountsNoProfile += 1;
            else if (outcome === 'thin') c.accountsThin += 1;
            else if (outcome === 'quiet') c.accountsQuiet += 1;
            else c.accountsReview += 1;
            if (flag) pass.accountFlags.push(flag);
          } catch {
            c.errors += 1;
            this.remember(`u ${accountId}`, at, false);
          }
        }
        if (await breathe()) return this.finish(pass);
      }
    } catch {
      c.errors += 1;
    }
    return this.finish(pass);
  }

  private finish(pass: PublicCountPass): PublicCountPass {
    pass.accountFlags.sort((x, y) => y.score - x.score);
    this.last = pass.coverage;
    return pass;
  }
}

/** One line on what a pass did and did not judge, for the feed's log line. */
export function publicCountCoverageLine(c: PublicCountCoverage): string {
  const notJudged = c.pairsNoRecord + c.pairsThin;
  return (
    `public-count coverage this pass: ${c.pairsLookedAt} of ${c.pairsInWindow} pairs looked at ` +
    `(${c.pairsNotDue} looked at earlier, ${c.pairsDeferred} left for the next pass); ` +
    `${notJudged} NOT JUDGED (${c.pairsNoRecord} with no head-to-head record, ${c.pairsThin} too thin), ` +
    `${c.pairsQuiet} judged and quiet, ${c.pairsFired} fired; ` +
    `${c.accountsLookedAt} accounts looked at, ${c.accountsNoProfile + c.accountsThin} NOT JUDGED, ` +
    `${c.accountsReview} for review; ${c.errors} errors. ` +
    `No flag is not a clearance: head-to-head records exist only for viewers with HUD access.`
  );
}
