/**
 * The Phase 12 policy digest hashes every runtime file that can change a
 * Phase 12 candidate decision or its legal form. The list is checked against
 * the actual transitive runtime import closure of the live policy, the sampler
 * and the pack (type-only imports excluded), so a new runtime import fails
 * here until it is either hashed or excluded with a reason.
 */
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { HORSE_REFERENCE_DECISION_SOURCE_FILES } from './HorseReferenceDecisionSources.js';
import { describe, expect, it } from 'vitest';
import {
  HORSE_PHASE12_POLICY_DIGEST_DEFINITION,
  HORSE_PHASE12_POLICY_DIAGNOSTIC_BOUNDARY,
  HORSE_PHASE12_POLICY_EXCLUDED_CLOSURE_FILES,
  HORSE_PHASE12_POLICY_SOURCE_FILES,
  HORSE_PHASE12_POLICY_SOURCE_REASONS,
  horsePhase12PolicyDigest,
  horsePhase12PolicyDigestOf,
  runningPhase12PolicySourceReader,
} from './HorsePhase12PolicyDigest.js';
import type { RemainingPolicyVariant } from './remainingVariants/RemainingVariantPolicyPack.js';

const serverRoot = fileURLToPath(new URL('../../', import.meta.url));
const VARIANTS: RemainingPolicyVariant[] = ['short_deck', 'pineapple', 'flh', 'flo8'];

/** Relative runtime import specifiers of one file (type-only imports excluded). */
function runtimeImports(file: string): string[] {
  const source = ts.createSourceFile(
    file,
    readFileSync(file, 'utf8'),
    ts.ScriptTarget.Latest,
    true
  );
  const out: string[] = [];
  for (const st of source.statements) {
    if (ts.isImportDeclaration(st)) {
      const clause = st.importClause;
      if (clause?.isTypeOnly) continue;
      const named = clause?.namedBindings;
      if (
        clause &&
        !clause.name &&
        named &&
        ts.isNamedImports(named) &&
        named.elements.length > 0 &&
        named.elements.every((e) => e.isTypeOnly)
      )
        continue;
      out.push((st.moduleSpecifier as ts.StringLiteral).text);
    } else if (ts.isExportDeclaration(st) && st.moduleSpecifier && !st.isTypeOnly) {
      out.push((st.moduleSpecifier as ts.StringLiteral).text);
    }
  }
  return out.filter((s) => s.startsWith('.'));
}
function runtimeClosure(roots: string[]): string[] {
  const seen = new Set<string>();
  const queue = roots.map((r) => path.join(serverRoot, r));
  while (queue.length) {
    const file = queue.shift()!;
    const rel = path.relative(serverRoot, file).split(path.sep).join('/');
    if (seen.has(rel)) continue;
    seen.add(rel);
    if (HORSE_PHASE12_POLICY_DIAGNOSTIC_BOUNDARY.includes(rel)) continue;
    for (const spec of runtimeImports(file)) {
      const target = path.resolve(path.dirname(file), spec).replace(/\.js$/, '.ts');
      if (!existsSync(target)) throw new Error(`unresolved ${spec} from ${rel}`);
      queue.push(target);
    }
  }
  return [...seen].sort();
}

describe('P12.2 Phase 12 policy digest', () => {
  it('hashes or names every runtime closure file of the policy, the sampler and the pack', () => {
    const closure = runtimeClosure([
      'src/engine/remainingVariants/RemainingVariantLivePolicy.ts',
      'src/engine/remainingVariants/RemainingVariantSampler.ts',
      'src/engine/remainingVariants/RemainingVariantPolicyPack.ts',
    ]);
    // 29 since 2026-10-23: HorseMind also reads HorseOpponentMemory.
    // 30 since 2026-10-24: HorseMind also reads HorseWinnerRead.
    // 32 since 2026-10-25: HorseMind notes read telemetry (BrainTelemetry).
    // 33: river-call category and confidence evidence is a hashed owner.
    // 34: private river board contact is an independently hashed pure source.
    // 35: conditional river position evidence is learned by HorseMind.
    // 37: exact-context river reads add their public parser and canonical pot arithmetic.
    // 39: the closure includes both original public domains and continuation-plan invalidation.
    // 40 since 2026-11-07: HorseMind reads the fast call-down river window (HorseFastCalldownRead).
    // MTT read admission adds source provenance, the tournament context status and ante math.
    // 44 since 2026-11-13: HorseMind reads the opponent style read (HorseOpponentStyle).
    // 45 since 2026-11-13: the style options ask for their shadow arm (HorseStyleShadow).
    // 46 since 2026-11-14: HorseMind reads the Omaha tight read (HorseOmahaTightOpponent).
    // 47 since 2026-11-15: HorseMind reads the durable shown river record (HorseLongShownMemory).
    // 48 since 2026-11-15: HorseLogic takes the think time from horsePublicActionTime.
    // 50 since 2026-11-16: HorseMind reads the heads-up tight-folder read (HorseHuTightBigBlindSteal),
    // which brings the heads-up open bands (HorseNlhOpenSize) into the closure.
    // 51 since 2026-11-17: HorseMind carries the postflop read by street and flop texture (HorseOmahaStreetRead).
    // 52 since 2026-11-18: HorseMind reads the per-decision mode of omahaReadIsByStreetAndTexture (HorseOmahaReadByStreetMode).
    // 53 since 2026-11-18: HorseMind carries how a re-raiser answers being re-raised (HorseOmahaReraiseResponse).
    // 55 since 2026-11-19: HorseMind carries what a flop bet showed (HorseOmahaFlopShown) and the price behind a
    // fold-to-raise cell (HorseOmahaStreetReadPrice).
    // 56 since 2026-11-19: both Omaha pack gates read their depth from omaha/OmahaPackDepth.
    // 57 since 2026-11-19: HorseEval reads the PLO4/PLO5 high-only scope from HorsePlo45High.
    // 60 since 2026-11-20: HorseMind reads the lifetime opponent profile (opponentHud/OpponentHudExploit, OpponentHud,
    // OpponentHudProfile; option omahaOpponentLifetimeHud).
    // 86 since 2026-11-22: OpponentHud wires the math-core HUD adapters (OmahaMathCoreHudRecords,
    // OmahaMathCoreTurnRiverHud; #11720/#11725), bringing the already-hashed OmahaMathCore files into closure.
    // 87 since 2026-11-25: HorseMind carries how an opener answers a 3-bet of his own open (HorseOpenerAnswersThreeBet).
    // 88 since 2026-11-26: HorseLogic, OpponentHud, OpponentHudExploit and the math core read the equilibrium anchor
    // (HorseEquilibriumAnchor; lane prior-anchor, readers default OFF).
    // 89 since 2026-12-04: HorseEval scores the bomb-pot facing-bet read on the integer fast score
    // (HorseOmahaFastScore; omahaBombPotFacingBetIsPriced v2, default OFF).
    // 104 since 2026-12-07: HorseMind and HorseOpponentExploit read opponentWagerFrequencyPricesTheCall
    // (HorseOpponentWagerFrequency) and opponentRecordIsOnePerPlayer (opponentRecord/: Read, Sections, Decision,
    // Constants .ts + .json, RecordBetRead, ShowdownReveal) plus the bet-read learners' closure (including
    // HorseOmahaBetRead, HorseHoldemBetRead, recency modules, and HorseRecordKey).
    expect(closure).toHaveLength(104);
    expect(closure).toContain('src/engine/HorseStyleShadow.ts');
    expect(HORSE_PHASE12_POLICY_SOURCE_FILES).toContain('src/engine/HorseStyleShadow.ts');
    expect(closure).toContain('src/engine/HorseOpponentStyle.ts');
    expect(HORSE_PHASE12_POLICY_SOURCE_FILES).toContain('src/engine/HorseOpponentStyle.ts');
    expect(closure).toContain('src/engine/HorseTournamentContextProvenance.ts');
    expect(closure).toContain('src/engine/HorseFastCalldownRead.ts');
    expect(HORSE_PHASE12_POLICY_SOURCE_FILES).toContain('src/engine/HorseFastCalldownRead.ts');
    expect(closure).toContain('src/engine/HorsePublicMemoryDomain.ts');
    expect(closure).toContain('src/engine/HorseContinuationPlanInvalidation.ts');
    expect(closure).toContain('src/engine/HorseMultiwayRiverRead.ts');
    expect(closure).toContain('src/engine/multiway/JointPotDistribution.ts');
    expect(HORSE_PHASE12_POLICY_SOURCE_FILES).toContain('src/engine/HorseMultiwayRiverRead.ts');
    expect(closure).toContain('src/engine/HorseRiverPositionRead.ts');
    expect(HORSE_PHASE12_POLICY_SOURCE_FILES).toContain('src/engine/HorseRiverPositionRead.ts');
    expect(closure).toContain('src/engine/HorseBoardContact.ts');
    expect(HORSE_PHASE12_POLICY_SOURCE_FILES).toContain('src/engine/HorseBoardContact.ts');
    expect(HORSE_PHASE12_POLICY_SOURCE_FILES).toContain('src/engine/HorseRiverCallEvidence.ts');
    expect(closure).toContain('src/engine/HorseOpponentMemory.ts');
    expect(HORSE_PHASE12_POLICY_SOURCE_FILES).toContain('src/engine/HorseContinuation.ts');
    const hashed = new Set(HORSE_PHASE12_POLICY_SOURCE_FILES);
    const excluded = new Set(Object.keys(HORSE_PHASE12_POLICY_EXCLUDED_CLOSURE_FILES));
    for (const file of closure)
      expect(hashed.has(file) !== excluded.has(file), `${file} hashed xor excluded`).toBe(true);
    // Every excluded file is really in the closure, and nothing is both.
    for (const file of excluded) expect(closure).toContain(file);
    // Beyond the closure: the owner that invokes and legalizes the policy, the
    // registry that routes the variant to it, and (v2, 2026-10-16) the
    // reference decision's own sources the packs return wherever they do not
    // deviate (HorseReferenceDecisionSources.test.ts pins that list).
    expect([...hashed].filter((f) => !closure.includes(f)).sort()).toEqual(
      [
        'src/engine/HorseLogic.ts',
        'src/engine/HorsePolicyRegistry.ts',
        ...HORSE_REFERENCE_DECISION_SOURCE_FILES.filter((f) => !closure.includes(f)),
      ].sort()
    );
  });

  it('names the files the brief requires and gives every hashed file a reason', () => {
    for (const file of [
      'src/engine/BettingStructure.ts',
      'src/engine/HorseFiveCardScore.ts',
      'src/config/rakeSpec.ts',
      'src/config/tableSeating.ts',
      'src/engine/VariantRules.ts',
      'src/engine/HorseEval.ts',
      'src/engine/HorseLogic.ts',
      'src/engine/PokerEngine.ts',
      'src/engine/plo4/Plo4LivePolicy.ts',
      'src/engine/plo4/Plo4PolicyPack.ts',
      'src/engine/omaha/OmahaCardFacts.ts',
    ])
      expect(HORSE_PHASE12_POLICY_SOURCE_FILES).toContain(file);
    for (const file of HORSE_PHASE12_POLICY_SOURCE_FILES) {
      expect(HORSE_PHASE12_POLICY_SOURCE_REASONS[file].length).toBeGreaterThan(20);
      expect(existsSync(path.join(serverRoot, file))).toBe(true);
    }
    for (const reason of Object.values(HORSE_PHASE12_POLICY_EXCLUDED_CLOSURE_FILES))
      expect(reason.length).toBeGreaterThan(20);
    expect(HORSE_PHASE12_POLICY_DIGEST_DEFINITION).toBe('horse-phase12-policy-digest-v4');
  });

  it('gives each pack its own digest, moves with any hashed byte, and fails closed', () => {
    const digests = VARIANTS.map((v) => horsePhase12PolicyDigest(v));
    for (const d of digests) expect(d).toMatch(/^[0-9a-f]{64}$/);
    expect(new Set(digests).size).toBe(4);
    for (const v of VARIANTS)
      expect(horsePhase12PolicyDigestOf(v, runningPhase12PolicySourceReader)).toBe(
        horsePhase12PolicyDigest(v)
      );
    const edited = (target: string) => (file: string) =>
      file === target
        ? Buffer.concat([runningPhase12PolicySourceReader(file), Buffer.from('\n')])
        : runningPhase12PolicySourceReader(file);
    for (const file of [
      'src/engine/BettingStructure.ts',
      'src/engine/HorseLogic.ts',
      'src/config/rakeSpec.ts',
    ])
      expect(horsePhase12PolicyDigestOf('flh', edited(file))).not.toBe(
        horsePhase12PolicyDigest('flh')
      );
    expect(
      horsePhase12PolicyDigestOf('flo8', (file) => {
        if (file.endsWith('OmahaCardFacts.ts')) throw new Error('unreadable');
        return runningPhase12PolicySourceReader(file);
      })
    ).toBeNull();
    expect(
      horsePhase12PolicyDigestOf('plo5' as RemainingPolicyVariant, () => Buffer.from(''))
    ).toBeNull();
  });
});
