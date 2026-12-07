/**
 * A MEASURING HARNESS SEEDS THE STRATEGY STREAM THROUGH ONE MIXER (2026-12-05)
 *
 * WHY. The strategy stream (HorseEval.fastRandom) is xorshift32. Seeded with a small integer its first draws are
 * near zero: 1 -> 0.00006, 7 -> 0.00044, 42 -> 0.00264. The replay harnesses re-seeded it with those raw integers at
 * EVERY node (replayAt and its COMPLAINT_SEEDS, the memory-ON replay's 1/7/42, the flag-off cross-build replay's
 * [1, 20261122], the option cost table's one seed), so in every replayed node every `fastRandom() < p` roll fired
 * and every jitter drew its extreme: an arm that still held a roll was measured with the roll always on (LAND15 B4:
 * PLO5 VPIP ON-OFF +2.38 on seeds 1/7/42 against +0.43 on mixed seeds; NLH +4.82 against +0.91). Live play never
 * had it: the worker seeds each decision from a sha256 key through an avalanche (workerRuntime.requestRngSeed).
 *
 * THE RULE.
 *  (a) Every `seedFastRandom(...)` in a benchmark, replay or script passes harnessStreamSeed(nodeKey, seed) (or
 *      harnessStreamSeedFor, or a name the same file assigns from either). Only a `*.test.ts` file may pin the
 *      raw stream (pinnedRawSeeds): a regression test written against it, never a measurement. The few that seed
 *      ONCE per run or per dealt hand from an already spread seed (a Weyl product, a sha256) are listed below by
 *      their exact call, each with its reason; editing one of those calls fails this law until it is looked at.
 *  (b) The first draw after harnessStreamSeed is uniform over 10,000 nodes for every harness seed index, and the
 *      raw scheme it replaced is not (the check can fail).
 *  (c) The scripts' copy (scripts/ops/horse-decision-crossbuild-replay-lib.mjs) equals the engine's on 10,000 keys.
 *  (d) (2026-12-05, FIND15) A LAW TEST THAT REPLAYS RECORDED HANDS is a measuring harness too. (a) reads only the
 *      harness roots and skips every `*.test.ts`, so the Phase 3 law (HorseFourBetThenFoldRealHands, 83 real hands)
 *      reseeded the stream raw by itself, never through replayAt, and passed only because the first raw draw put the
 *      strength jitter at ~0 (on 200 node-mixed streams it found 13 hand-styles taking the path). So every
 *      `seedFastRandom(...)` in a `*.law.test.ts` under server/src that imports a `.fixture.json` or is named
 *      realHands goes through harnessStreamSeed / harnessStreamSeedFor (a regression pin says so with
 *      pinnedRawSeeds). The raw calls of 2026-12-05 are listed by exact call (a ratchet: an entry that no longer
 *      exists fails, so a law moved onto the helper leaves the list); a new or edited raw call fails.
 *
 * Root cause record: docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md, "A replay harness seeds the strategy stream
 * through one mixer".
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  HARNESS_SEED_SCHEME,
  harnessStreamSeed,
  harnessStreamSeedFor,
  pinnedRawSeeds,
} from '../server/src/engine/harnessStreamSeed';
import {
  HARNESS_SEED_SCHEME as SCRIPT_SCHEME,
  harnessStreamSeed as scriptHarnessStreamSeed,
} from '../scripts/ops/horse-decision-crossbuild-replay-lib.mjs';

const ROOT = join(__dirname, '..');

/** The harness trees the rule covers (tests themselves pin their own streams and are not harnesses). */
const HARNESS_ROOTS = ['server/src/benchmark', 'server/src/testing', 'server/scripts', 'scripts'];
const HARNESS_FILES = ['server/src/engine/HorseComplaintReplay.ts'];
const CODE = /\.(ts|mts|cts|js|mjs|cjs)$/;
const NOT_HARNESS = /\.test\.(ts|tsx|mts|js|mjs)$|\.d\.ts$|\/node_modules\//;

/** Seeded ONCE per run or per dealt hand from an already spread seed; the stream then runs across many decisions.
 *  Measured first draws over each seed domain: uniform (KS <= 0.009 on 10,000 seeds), unlike the raw node seeds. */
const SEEDED_ONCE_FROM_A_SPREAD_SEED: Record<string, string> = {
  'server/src/benchmark/GtoV31HumanReplay.ts|seedFastRandom(stableSeed(hand.handId, node.ord))':
    'sha256 of the hand and node: already uniform per node',
  'server/src/benchmark/HoldemCashActionProbe.ts|seedFastRandom((seed + n * 104729) >>> 0)':
    'once per table run; the stream then runs across every hand of the run',
  'server/src/benchmark/HoldemPersonaPreflopProbe.ts|seedFastRandom((seed + seats * 104729) >>> 0)':
    'once per arm run; the stream then runs across every hand of the run',
  'server/src/benchmark/HoldemPersonaReRaiseProbe.ts|seedFastRandom((seed + seats * 104729) >>> 0)':
    'once per arm run; the stream then runs across every hand of the run',
  'server/src/benchmark/HoldemProvingGroundHarness.ts|seedFastRandom(decisionSeed)':
    'once per proving-ground hand; the deal and every decision of the hand follow on the stream',
  'server/src/benchmark/HorseLeague.ts|seedFastRandom(handSeed)':
    'once per league hand from runSeed ^ c * golden (Weyl); the shuffle consumes the first draws',
  'server/src/benchmark/HorseLeagueSpotConditioned.ts|seedFastRandom(handSeed)':
    'the league deal for a hand seed (Weyl); the shuffle consumes the draws',
  'server/src/benchmark/HorseSolverAgreement.ts|seedFastRandom((i + 1) * 2654435761)':
    'Weyl product per spot (first draw KS 0.006 over 10,000)',
  'server/src/benchmark/HorseTournamentLeague.ts|seedFastRandom((seed ^ Math.imul(hand + 1, 104729) ^ Math.imul(action + 1, 1009) ^ hero.seat) >>> 0)':
    'xor of Weyl products per decision (first draw KS 0.002 over 10,000)',
  'server/src/benchmark/Plo4PolicyLeague.ts|seedFastRandom((seed ^ Math.imul(p.seat, 1009) ^ 120012) >>> 0 || 1)':
    'once per seat deal of a hand; the deal consumes the draws',
  'server/src/benchmark/Plo4PolicyLeague.ts|seedFastRandom(actionSeed)':
    'xor of Weyl products per decision (first draw KS 0.009 over 10,000)',
  'server/src/testing/lightningStrengthMatrix.ts|seedFastRandom(opts.seed)':
    'once per matrix run; the stream then runs across every hand of the run',
};

function walk(dir: string, out: string[]): void {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) walk(full, out);
    else if (CODE.test(name) && !NOT_HARNESS.test(full)) out.push(full);
  }
}

/** The argument text of each `seedFastRandom(` call (balanced parentheses), whitespace collapsed. */
function streamSeedCalls(source: string): string[] {
  const calls: string[] = [];
  const re = /(?<![\w$])(?:[\w$]+\.)?seedFastRandom\s*\(/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(source))) {
    const before = source.slice(Math.max(0, source.lastIndexOf('\n', m.index) + 1), m.index);
    if (/\b(function|import|export\s+function)\b/.test(before) || /\/\/|^\s*\*/.test(before))
      continue;
    let depth = 1;
    let i = m.index + m[0].length;
    for (; i < source.length && depth > 0; i++) {
      if (source[i] === '(') depth++;
      else if (source[i] === ')') depth--;
    }
    calls.push(
      source
        .slice(m.index + m[0].length, i - 1)
        .replace(/\s+/g, ' ')
        .trim()
    );
  }
  return calls;
}

/** True when the call's seed comes from harnessStreamSeed, directly or through a name assigned from it. */
function seedIsMixed(arg: string, source: string): boolean {
  if (/^harnessStreamSeed(For)?\s*\(/.test(arg)) return true;
  if (!/^[\w$]+$/.test(arg)) return false;
  return new RegExp(`\\b${arg}\\s*=\\s*harnessStreamSeed(For)?\\s*\\(`).test(source);
}

/** Every non-test source that calls pinnedRawSeeds: only regression tests may pin the raw stream. */
function pinnedOutsideTests(): string[] {
  const files: string[] = [];
  for (const r of [...HARNESS_ROOTS, 'server/src']) walk(join(ROOT, r), files);
  const out = new Set<string>();
  for (const full of files) {
    const rel = relative(ROOT, full).split('\\').join('/');
    if (rel === 'server/src/engine/harnessStreamSeed.ts') continue;
    if (/(?<![\w$])pinnedRawSeeds\s*\(/.test(readFileSync(full, 'utf8'))) out.add(rel);
  }
  return [...out].sort();
}

function violations(): string[] {
  const files: string[] = [];
  for (const r of HARNESS_ROOTS) walk(join(ROOT, r), files);
  for (const f of HARNESS_FILES) files.push(join(ROOT, f));
  const bad: string[] = [];
  for (const full of files) {
    const rel = relative(ROOT, full).split('\\').join('/');
    const src = readFileSync(full, 'utf8');
    if (!src.includes('seedFastRandom')) continue;
    for (const arg of streamSeedCalls(src)) {
      if (seedIsMixed(arg, src)) continue;
      const key = `${rel}|seedFastRandom(${arg})`;
      if (!(key in SEEDED_ONCE_FROM_A_SPREAD_SEED)) bad.push(key);
    }
  }
  return bad;
}

const xorshiftFirst = (seed: number): number => {
  let s = seed >>> 0 || 1;
  s ^= s << 13;
  s ^= s >>> 17;
  s ^= s << 5;
  return (s >>> 0) / 0x100000000;
};

/** Kolmogorov-Smirnov distance of the draws from U(0,1). */
function ks(draws: number[]): number {
  const s = [...draws].sort((a, b) => a - b);
  let d = 0;
  s.forEach((x, i) => {
    d = Math.max(d, Math.abs(x - i / s.length), Math.abs(x - (i + 1) / s.length));
  });
  return d;
}

/** 10,000 node keys shaped like replayNodeKey: neighbouring nodes differ in one small field only. */
const NODE_KEYS = Array.from({ length: 10_000 }, (_, i) =>
  JSON.stringify([
    1 + (i % 6),
    ['Ah', 'Kd', 'Qs', 'Jc'].slice(0, 2 + (i % 3)),
    { street: ['preflop', 'flop', 'turn', 'river'][i % 4], pot: 1 + (i >> 2), toCall: i % 7 },
  ])
);
const HARNESS_SEED_INDICES = [1, 7, 42, 99, 2026, 3, 11, 17, 23, 31, 20261122];
/** 1% two-sided KS critical value for n = 10,000. */
const KS_CRIT = 1.63 / Math.sqrt(10_000);

const REAL_HAND_LAW_RAW_20261205: readonly string[] = Object.freeze([
  'server/src/engine/AHoldemAllInCallReferenceReceiptIsValid.law.test.ts|seedFastRandom(1)',
  'server/src/engine/AHoldemAllInCallReferenceReceiptIsValid.law.test.ts|seedFastRandom(seed)',
  'server/src/engine/AHoldemTournamentAllInCallIsPriced.law.test.ts|seedFastRandom(seed)',
  'server/src/engine/HoldemHotpathLatencyBitIdentical.law.test.ts|seedFastRandom(12345)',
  'server/src/engine/HoldemHotpathLatencyBitIdentical.law.test.ts|seedFastRandom(2026)',
  'server/src/engine/HoldemHotpathLatencyBitIdentical.law.test.ts|seedFastRandom(777)',
  'server/src/engine/HoldemValueAndCallsArePriced.law.test.ts|seedFastRandom(4242)',
  'server/src/engine/HorseOmahaBlanketRowsOffInPlo45Cash.law.test.ts|seedFastRandom(1)',
  'server/src/engine/HorseOmahaCheckedToBetMeasuredResponse.law.test.ts|seedFastRandom(seed)',
  'server/src/engine/HorseOmahaNoBlanketRule.law.test.ts|seedFastRandom(seed)',
  'server/src/engine/HorseOmahaNoCategoricalRules.law.test.ts|seedFastRandom(seed)',
  'server/src/engine/HorseOmahaOptionGameScope.law.test.ts|seedFastRandom(1)',
  'server/src/engine/HorseOmahaPreflopReraiseDefence.realHands.law.test.ts|seedFastRandom(seed)',
  'server/src/engine/HorseOmahaReraisedPositionVsEveryone.realHands.law.test.ts|seedFastRandom(seed)',
  'server/src/engine/HorseOmahaReraisedPotPriced.realHands.law.test.ts|seedFastRandom(seed)',
  'server/src/engine/HorseOmahaRiverBetCheckRecord.law.test.ts|seedFastRandom(seed)',
  'server/src/engine/HorseOmahaRiverBetFoldRecord.law.test.ts|seedFastRandom(seed)',
  'server/src/engine/HorseOmahaRiverCheckedToBet.law.test.ts|seedFastRandom(seed)',
  'server/src/engine/HorseOmahaRiverFirstToActBet.law.test.ts|seedFastRandom(seed)',
  'server/src/engine/HorsePlayStyles.law.test.ts|seedFastRandom(seed)',
  'server/src/engine/HorseWagerRuleStageReceipts.law.test.ts|seedFastRandom(seed)',
  'server/src/engine/aVpipFloorLimpFoldsToARaise.law.test.ts|seedFastRandom(7)',
  'server/src/engine/aVpipFloorLimpFoldsToARaise.law.test.ts|seedFastRandom(seed)',
  'server/src/engine/anOmahaOpenerFacingThreeBetRealisedPrice.law.test.ts|seedFastRandom(seed)',
  'server/src/engine/anOmahaReraisedPotFoldReraiseIsPriced.realHands.law.test.ts|seedFastRandom(seed)',
  'server/src/engine/omahaMathCore/OmahaMathCoreNoCategoricalRules.law.test.ts|seedFastRandom(1)',
  'server/src/engine/omahaMathCore/OmahaMathCoreNoCategoricalRulesFallback.law.test.ts|seedFastRandom(1)',
]);

/** The law tests that replay recorded hands: a `*.law.test.ts` under server/src importing a `.fixture.json`, or named
 *  realHands. */
function realHandLawFiles(): string[] {
  const all: string[] = [];
  const walkAll = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      if (name === 'node_modules' || name.startsWith('.')) continue;
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walkAll(full);
      else if (name.endsWith('.law.test.ts')) all.push(full);
    }
  };
  walkAll(join(ROOT, 'server/src'));
  return all.filter(
    (full) =>
      /realHands/i.test(full) || /from\s+'[^']*\.fixture\.json'/.test(readFileSync(full, 'utf8'))
  );
}

/** The raw stream seeds of the real-hand law tests, as `<file>|seedFastRandom(<arg>)`. */
function realHandLawRawSeeds(): string[] {
  const out: string[] = [];
  for (const full of realHandLawFiles()) {
    const rel = relative(ROOT, full).split('\\').join('/');
    const src = readFileSync(full, 'utf8');
    for (const arg of streamSeedCalls(src))
      if (!seedIsMixed(arg, src)) out.push(`${rel}|seedFastRandom(${arg})`);
  }
  return [...new Set(out)].sort();
}

describe('a measuring harness seeds the strategy stream through one mixer', () => {
  it('(a) every stream seed in a benchmark, replay or script goes through harnessStreamSeed', () => {
    expect(violations()).toEqual([]);
  });

  it('(d) a real-hand law test seeds the stream through the helper; only the listed raw calls of 2026-12-05 remain', () => {
    const raw = realHandLawRawSeeds();
    expect(raw.filter((k) => !REAL_HAND_LAW_RAW_20261205.includes(k))).toEqual([]);
    // ratchet: a listed call that is gone (moved onto the helper) leaves the list
    expect(REAL_HAND_LAW_RAW_20261205.filter((k) => !raw.includes(k))).toEqual([]);
  });

  it('(d) the Phase 3 law (83 real 4-bet-then-fold hands) is a real-hand law and is on the helper', () => {
    const f = 'server/src/engine/HorseFourBetThenFoldRealHands.law.test.ts';
    expect(realHandLawFiles().map((x) => relative(ROOT, x).split('\\').join('/'))).toContain(f);
    const src = readFileSync(join(ROOT, f), 'utf8');
    expect(streamSeedCalls(src)).toEqual(['harnessStreamSeedFor(seeds, nodeKey, seed)']);
    // the scan can fail: the raw scheme it replaced is caught
    expect(
      streamSeedCalls('seedFastRandom(mixed ? harnessStreamSeed(k, seed) : seed);').map((c) =>
        seedIsMixed(c, '')
      )
    ).toEqual([false]);
  });

  it('(a) only a test file pins the raw stream (pinnedRawSeeds)', () => {
    expect(pinnedOutsideTests()).toEqual([]);
  });

  it('(a) a pinned list reaches the stream raw, any other list mixed', () => {
    const k = NODE_KEYS[5];
    expect(harnessStreamSeedFor(pinnedRawSeeds([1, 7, 42]), k, 7)).toBe(7);
    expect(harnessStreamSeedFor([1, 7, 42], k, 7)).toBe(harnessStreamSeed(k, 7));
    expect(harnessStreamSeedFor([...pinnedRawSeeds([1])], k, 1)).toBe(harnessStreamSeed(k, 1));
  });

  it('(a) the scan sees a raw seed, a seed through the helper and a name assigned from it (non-vacuity)', () => {
    const raw = 'for (const seed of seeds) {\n  seedFastRandom(seed);\n}';
    expect(streamSeedCalls(raw)).toEqual(['seed']);
    expect(seedIsMixed('seed', raw)).toBe(false);
    expect(streamSeedCalls('B.seedFastRandom(1);')).toEqual(['1']);
    expect(seedIsMixed('1', 'B.seedFastRandom(1);')).toBe(false);
    const direct = 'seedFastRandom(harnessStreamSeed(nodeKey, seed));';
    expect(seedIsMixed(streamSeedCalls(direct)[0], direct)).toBe(true);
    const named =
      'const streamSeed = harnessStreamSeed(line, seed);\nB.seedFastRandom(streamSeed);';
    expect(seedIsMixed(streamSeedCalls(named)[0], named)).toBe(true);
    expect(streamSeedCalls('export function seedFastRandom(seed: number): void {')).toEqual([]);
  });

  it('(a) the replay harnesses named in the root cause seed through the helper', () => {
    for (const f of [
      'server/src/engine/HorseComplaintReplay.ts',
      'server/src/benchmark/ReplayOpponentMemory.ts',
      'scripts/ops/horse-decision-crossbuild-replay-engine.mjs',
      'scripts/ops/horse-option-cost.mjs',
    ]) {
      const src = readFileSync(join(ROOT, f), 'utf8');
      const calls = streamSeedCalls(src);
      expect(calls.length, f).toBeGreaterThan(0);
      for (const c of calls) expect(seedIsMixed(c, src), `${f}: seedFastRandom(${c})`).toBe(true);
    }
  });

  it('(b) the first draw is uniform over 10,000 nodes for every harness seed index', () => {
    for (const seed of HARNESS_SEED_INDICES) {
      const draws = NODE_KEYS.map((k) => xorshiftFirst(harnessStreamSeed(k, seed)));
      const d = ks(draws);
      expect(d, `seed index ${seed}: KS ${d.toFixed(4)}`).toBeLessThan(KS_CRIT);
      const low = draws.filter((u) => u < 0.05).length / draws.length;
      expect(Math.abs(low - 0.05), `seed index ${seed}: P(u<0.05) ${low}`).toBeLessThan(0.01);
    }
  });

  it('(b) the raw scheme it replaced fails the same check (the check can fail)', () => {
    for (const seed of [1, 7, 42]) {
      const draws = NODE_KEYS.map(() => xorshiftFirst(seed));
      expect(ks(draws)).toBeGreaterThan(0.9);
    }
  });

  it('(b) two arms replaying the same node with the same seed index get the same stream; seeds differ', () => {
    const k = NODE_KEYS[123];
    expect(harnessStreamSeed(k, 7)).toBe(harnessStreamSeed(k, 7));
    expect(new Set(HARNESS_SEED_INDICES.map((s) => harnessStreamSeed(k, s))).size).toBe(
      HARNESS_SEED_INDICES.length
    );
    for (const k2 of NODE_KEYS) expect(harnessStreamSeed(k2, 1)).not.toBe(0);
  });

  it('(c) the scripts copy equals the engine helper on 10,000 keys and names the same scheme', () => {
    expect(SCRIPT_SCHEME).toBe(HARNESS_SEED_SCHEME);
    NODE_KEYS.forEach((k, i) => {
      const seed = HARNESS_SEED_INDICES[i % HARNESS_SEED_INDICES.length] + i;
      expect(scriptHarnessStreamSeed(k, seed)).toBe(harnessStreamSeed(k, seed));
    });
  });
});
