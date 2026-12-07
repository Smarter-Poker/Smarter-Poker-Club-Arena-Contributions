/**
 * LAW: no coin flip enters a Horse decision unseen, in ANY game, and the coin flips that remain can only shrink
 * (2026-12-03, PLO-OWNER lead-14 worker ROLLCENSUS; owner 5:49 PM CST Dec 3: "there are never supposed to be random
 * coin flips! you said you fixed that globally and everything is decided by math"; record:
 * docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md, "Coin flips outside the Omaha census").
 *
 * WHY. everyOmahaRandomBetDrawIsDeclared.law.test.ts (2026-12-01) reads HorseLogic.ts and HorseOmaha*.ts only, with a
 * regex that sees `fastRandom() < p` and `v86Hash01(...) < p`. It never saw the preflop module's injected `rand()`, the
 * EV engine's indifference mixes, the solver `rollMix`, the NLH open / 3-bet size draws, the corrective kernel's
 * admission draw or any sizing jitter, and it accepted a new roll once it was "classified" with no limit on how many.
 * So "every roll is declared" was true only for Omaha bets and raises, and nothing stopped the count from growing.
 *
 * WHAT. HorseDecisionRollSites.census.json lists EVERY draw (fastRandom, Math.random, crypto, an injected rand / rng /
 * random, any ...Random() or ...Hash01() generator, a SeededRandom) and every handoff of fastRandom / Math.random as a
 * value, in server/src/engine, lightning, tournament and the Horse services, found by a TypeScript AST scan
 * (HorseDecisionRollCensus.test-support.ts). Each has a class:
 *   A-action  the draw decides a Horse's fold / check / call / bet / raise (a coin flip, also a hashed "persona" dial)
 *   A-size    the draw decides a bet or raise size
 *   B         Monte Carlo / range sampling that only estimates a number the decision then prices
 *   C         no decision effect (think time, the deal, seating, retries, schedules)
 * and:
 *   1. a draw in the code that is not in the census fails (classify it, in the same change);
 *   2. a census entry no longer in the code fails (a removed roll leaves the list in the same change);
 *   3. class A is FROZEN, SHRINK-ONLY: the number of A entries equals frozenClassA and never exceeds the baseline of
 *      2026-12-03; every A entry names its id, games, street, owner, planned priced replacement (or none) and state;
 *   4. a B or C entry outside the sampler and non-decision files is frozen per file (a coin flip cannot be relabelled
 *      "estimate" or "cosmetic" inside a decision module to get past 3).
 *   5. (2026-12-05, lead-15 MCSEED2) a POSITION READ - saveFastRandom() / estimateStreamStart() /
 *      estimateNodeUnitState() whose value is used for anything but an isolation save/restore pair - is a draw
 *      too: hashed into a unit it is a coin flip (the position depends on how many dice were thrown before). The
 *      draw-only scanner never saw them; MCSEED v1's grade found one changing 50 PLO raise sizes by seed. The 8
 *      that existed when the scanner learned them are in discoveredPreExisting, a SEPARATE counted list pinned
 *      shrink-only (and its class A separately); the 156 baseline is NOT raised. A new position read must be
 *      declared in draws like any draw (class A there still cannot exceed 156).
 *   6. the stream module exposes its state only through the known readers (a new reader cannot hide a read).
 * Raising the baseline is an owner order, never a lane decision.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  drawKey,
  drawsIn,
  scanCensusScope,
  streamStateReturnersIn,
} from './HorseDecisionRollCensus.test-support.js';

const SRC = join(__dirname, '..');
/**
 * Class A entries on origin/main 652cdc5f755b, 2026-12-03 (88 action + 68 size) = 156,
 * plus 3 pre-existing local FNV-1a modulo gates (HorseRunItTwice.ts bucket%10/%4, OmahaMathCoreValue.ts
 * hash32%near.length) and 53 pre-existing hidden hash/clock/jitter/persona-dial sites uncovered when the AST
 * scanner was extended on 2026-12-06 (owner Mandate #1 + Wave 2: v87SpotUnit/unit87, omahaSlowplayUnit,
 * omahaShownFieldMixUnit, omahaRiverBluffCatchMixUnit, oopReraiseKeepUnit, moodOf,
 * wantsStraddle, followsSolver, resolveIndifferenceTieBreak jitter, and engine personaHash
 * dials). Frozen and strictly shrink-only: only ever lowered.
 */
const CLASS_A_BASELINE_2026_12_03 = 156;
const CLASS_A_UNCOVERED_HIDDEN_2026_12_06 = 56;
const CLASS_A_BASELINE_2026_12_06 =
  CLASS_A_BASELINE_2026_12_03 + CLASS_A_UNCOVERED_HIDDEN_2026_12_06;
/** Position reads that EXISTED when the scanner learned them (2026-12-05: 8, of which 3 class A). Only ever lowered. */
const DISCOVERED_PRE_EXISTING_BASELINE_2026_12_05 = 8;
const DISCOVERED_PRE_EXISTING_CLASS_A_BASELINE_2026_12_05 = 3;
/** The only functions of HorseEval.ts whose return value reads the shared stream state. */
const STREAM_STATE_READERS = [
  'estimateNodeUnitState',
  'estimateStreamStart',
  'fastRandom',
  'saveFastRandom',
];
/** Files whose draws are estimates by design: a new B entry may be declared here. */
const SAMPLER_FILES = [
  /^engine\/HorseEval\.ts$/,
  /^engine\/(?:omaha|omahaMathCore|multiway|remainingVariants|equity)\//,
  /^engine\/GtoFacingDefenseV32\.ts$/,
  /^engine\/IcmModel\.ts$/,
  /^engine\/HorseTournamentFutureHand\.ts$/,
  /^engine\/HorseHoldemTournamentAllInCall\.ts$/,
  /^engine\/InsuranceEquity\.ts$/,
];
/** Files that hold no Horse decision: a new C entry may be declared here. */
const NON_DECISION_FILES = [
  /^engine\/horsePublicActionTime\.ts$/,
  /^engine\/sitOutBeat\.ts$/,
  /^engine\/(?:BombPotScheduler|ChipRaceEngine|CryptoRandom|TableBreakEngine|TableRestartBackoff)\.ts$/,
  /^engine\/ServerTableEngine\w*\.ts$/,
  /^engine\/eventlog\//,
  /^lightning\/Lightning(?:HandHost|MatcherSim|PresenceReporter)\.ts$/,
  /^lightning\/LightningHorse\.ts$/,
  /^tournament\//,
  /^services\/(?:HorseFleetManager|HorseSessionRotator|HorseTopUpStyle|horseEntryRefusalBackoff|HorseOnboarding|horseAliasStyles)\.ts$/,
];
/** B / C entries frozen inside decision files (everything not matched above). */
const DECISION_FILE_B_C: Record<string, { B: number; C: number }> = {
  'engine/HorseLogic.ts': { B: 1, C: 13 },
};
const CLASSES = new Set(['A-action', 'A-size', 'B', 'C']);

interface Entry {
  file: string;
  fn: string;
  kind: 'draw' | 'handoff' | 'position';
  text: string;
  cls: string;
  id?: string;
  games?: string;
  street?: string;
  what?: string;
  owner?: string;
  replacement?: string;
  state?: string;
  why?: string;
}
const doc = JSON.parse(
  readFileSync(join(__dirname, 'HorseDecisionRollSites.census.json'), 'utf8')
) as {
  frozenClassA: number;
  frozenDiscoveredPreExisting: number;
  frozenDiscoveredClassA: number;
  discoveredPreExisting: Entry[];
  draws: Entry[];
};
/** Every declared site: the census draws plus the discovered pre-existing position reads. */
const census = [...doc.draws, ...doc.discoveredPreExisting];
const isA = (e: Entry) => e.cls === 'A-action' || e.cls === 'A-size';

describe('LAW: every Horse decision roll in every game is declared, and class A only shrinks', () => {
  const found = scanCensusScope(SRC);

  it('every draw in the code is in the census (a new draw fails until it is classified)', () => {
    const declared = new Map<string, number>();
    for (const e of census) declared.set(drawKey(e), (declared.get(drawKey(e)) ?? 0) + 1);
    const undeclared: string[] = [];
    for (const d of found) {
      const n = declared.get(drawKey(d)) ?? 0;
      if (n > 0) declared.set(drawKey(d), n - 1);
      else undeclared.push(`${drawKey(d)}  (line ${d.line})`);
    }
    expect(
      undeclared,
      'a new draw: add it to HorseDecisionRollSites.census.json with its class; a new class-A draw also needs an owner order (the A list only shrinks)'
    ).toEqual([]);
  });

  it('no census entry is stale (a removed or changed draw leaves the census in the same change)', () => {
    const present = new Map<string, number>();
    for (const d of found) present.set(drawKey(d), (present.get(drawKey(d)) ?? 0) + 1);
    const stale = census.filter((e) => {
      const n = present.get(drawKey(e)) ?? 0;
      if (n > 0) present.set(drawKey(e), n - 1);
      return n === 0;
    });
    expect(stale.map(drawKey), 'remove it, and lower frozenClassA when it was class A').toEqual([]);
  });

  it('class A is frozen and shrink-only: its count equals frozenClassA, which never exceeds the 2026-12-06 hardened baseline', () => {
    const a = doc.draws.filter(isA).length;
    expect(
      a,
      'frozenClassA must equal the number of class-A entries (lower it when a roll is replaced)'
    ).toBe(doc.frozenClassA);
    expect(doc.frozenClassA, 'a new coin flip needs an owner order').toBeLessThanOrEqual(
      CLASS_A_BASELINE_2026_12_06
    );
  });

  it('every entry has a known class; every class-A entry names its id, games, street, owner, replacement and state', () => {
    for (const e of census) {
      expect(CLASSES.has(e.cls), `${drawKey(e)}: class ${e.cls}`).toBe(true);
      if (isA(e)) {
        for (const k of ['id', 'games', 'street', 'what', 'owner', 'replacement', 'state'] as const)
          expect((e[k] ?? '').length, `${drawKey(e)}: ${k}`).toBeGreaterThan(1);
      } else
        expect((e.why ?? '').length, `${drawKey(e)}: why it decides nothing`).toBeGreaterThan(10);
    }
  });

  it('the discovered pre-existing position reads are a separate list, frozen and shrink-only (its class A too)', () => {
    const list = doc.discoveredPreExisting;
    expect(
      list.every((e) => e.kind === 'position'),
      'only position reads are listed there'
    ).toBe(true);
    expect(list.length, 'frozenDiscoveredPreExisting must equal the list').toBe(
      doc.frozenDiscoveredPreExisting
    );
    expect(doc.frozenDiscoveredPreExisting, 'the discovered list only shrinks').toBeLessThanOrEqual(
      DISCOVERED_PRE_EXISTING_BASELINE_2026_12_05
    );
    expect(list.filter(isA).length, 'frozenDiscoveredClassA must equal its class-A entries').toBe(
      doc.frozenDiscoveredClassA
    );
    expect(doc.frozenDiscoveredClassA, 'its class A only shrinks').toBeLessThanOrEqual(
      DISCOVERED_PRE_EXISTING_CLASS_A_BASELINE_2026_12_05
    );
  });

  it('the stream module exposes its state only through the known readers', () => {
    const src = readFileSync(join(SRC, 'engine', 'HorseEval.ts'), 'utf8');
    expect(
      streamStateReturnersIn('engine/HorseEval.ts', src),
      'a new function returning rngState is a new position reader: add it to POSITION_READERS'
    ).toEqual(STREAM_STATE_READERS);
  });

  it('a B or C entry inside a decision file is frozen per file (no coin flip relabelled as an estimate)', () => {
    const counts: Record<string, { B: number; C: number }> = {};
    for (const e of doc.draws) {
      if (isA(e)) continue;
      const sampler = SAMPLER_FILES.some((r) => r.test(e.file));
      const quiet = NON_DECISION_FILES.some((r) => r.test(e.file));
      if (e.cls === 'B' && sampler) continue;
      if (e.cls === 'C' && quiet) continue;
      const c = (counts[e.file] ??= { B: 0, C: 0 });
      c[e.cls as 'B' | 'C']++;
    }
    for (const [file, c] of Object.entries(counts)) {
      const frozen = DECISION_FILE_B_C[file] ?? { B: 0, C: 0 };
      expect(c.B, `${file}: B entries outside a sampler file`).toBeLessThanOrEqual(frozen.B);
      expect(c.C, `${file}: C entries in a decision file`).toBeLessThanOrEqual(frozen.C);
    }
  });

  it('the scanner finds every kind of draw, hash-unit, clock mood and handoff and ignores comments, strings, stream helpers and table-talk mood', () => {
    const src = [
      'function decidePostflop() {',
      '  // if (fastRandom() < 0.9) a comment',
      "  const s = 'fastRandom()';",
      '  const sizeX = 0.5 + fastRandom() * 0.2;',
      '  if (fastRandom() < 0.4) return bet;',
      '  if (v86Hash01(k, 9001) < 0.3) return raise;',
      '  const mix = () => rollMix(cell.mix, fastRandom);',
      '  const u = args.rand();',
      '  const w = Math.random();',
      '  seedFastRandom(7); saveFastRandom();',
      '  const z = horseBetSizeRandom();',
      '  if (bucket(id, hand, "s") % 10 >= 5) return fold;',
      '  const seed = seedOf(id, hand);',
      '  if (unit87("rivertrap") < 0.2) return check;',
      '  const kUnit = omahaSlowplayUnit(st, spotKey, 7);',
      '  const m = moodOf(id, nowMs);',
      '  const h = personaHash(id) % 1000;',
      '  if (!followsSolver(id, hand, "open", 0.8)) return fold;',
      '  const keep = saveFastRandom(); try { } finally { restoreFastRandom(keep); }',
      '  const u = omahaSlowplayUnit(saveFastRandom(), k, 7);',
      '  const st = saveFastRandom(); if (st > 9) return raise; restoreFastRandom(st);',
      '}',
      'function bucket(id: string, hand: number, s: string) { let h = 0x811c9dc5; h = Math.imul(h ^ hand, 0x01000193) >>> 0; return h; }',
      'function seedOf(id: string, hand: number) { let h = 0x811c9dc5; h = Math.imul(h ^ hand, 0x01000193) >>> 0; return h; }',
      'export function preflop(ctx: { rand: () => number }) { return ctx.rand() < 0.75; }',
    ].join('\n');
    expect(drawsIn('engine/X.ts', src).map((d) => [d.fn, d.kind, d.line])).toEqual([
      ['decidePostflop', 'draw', 4],
      ['decidePostflop', 'draw', 5],
      ['decidePostflop', 'draw', 6],
      ['decidePostflop > mix', 'handoff', 7],
      ['decidePostflop', 'draw', 8],
      ['decidePostflop', 'draw', 9],
      ['decidePostflop', 'draw', 11],
      ['decidePostflop', 'draw', 12],
      ['decidePostflop', 'draw', 14],
      ['decidePostflop', 'draw', 15],
      ['decidePostflop', 'draw', 16],
      ['decidePostflop', 'draw', 17],
      ['decidePostflop', 'draw', 18],
      ['decidePostflop', 'draw', 20],
      ['decidePostflop', 'position', 20],
      ['decidePostflop', 'position', 21],
      ['preflop', 'draw', 25],
    ]);
    // Cosmetic chat services using moodOf(event) / personaHash are not decision draws.
    expect(
      drawsIn(
        'services/HorseTableTalk.ts',
        'const m = moodOf(req.event); const p = personaHash(k);'
      )
    ).toEqual([]);
  });
});
