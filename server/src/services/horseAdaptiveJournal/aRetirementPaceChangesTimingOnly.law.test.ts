/**
 * LAW (2026-12-07): THE HORSE JOURNAL RETIREMENT PACE CHANGES TIMING ONLY.
 *
 * horseAdaptiveJournal.minRetirementPassGapMs is the least time between two COMPLETE passes of
 * fn_prune_horse_adaptive_journal. It may only move WHEN the next pass starts, and only later:
 * 1. its compiled default is today's revisit delay, so with nothing published nothing changes;
 * 2. it never makes a pass sooner, and it never holds back a pass that stopped at a bound (budget, 250 hands,
 *    completed work, expired statistics, observations, legacy membership) or an unknown or busy pass;
 * 3. it reaches nothing but the adaptive owner's next deadline: it is not sent to the database, not stored, not part
 *    of any receipt, hand, decision, wallet or player-visible path;
 * 4. the module that defines it is a leaf with no transport, so it cannot write anything itself.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ADAPTIVE_RETIREMENT_BACKLOG_DELAY_MS } from './loop.js';
import {
  ADAPTIVE_RETIREMENT_PASS_GAP_COMPILED_MS,
  ADAPTIVE_RETIREMENT_PASS_GAP_MAX_MS,
  ADAPTIVE_RETIREMENT_PASS_GAP_MIN_MS,
  ADAPTIVE_RETIREMENT_PASS_GAP_SETTING,
  adaptiveRetentionNextDelayMs,
  type AdaptiveRetentionReceipt,
} from './retirementPace.js';
import { RUNTIME_SETTINGS_REGISTRY } from '../../engine/runtimeSettings/registry.js';

const SERVER_SRC = fileURLToPath(new URL('../../', import.meta.url));
const read = (p: string) => readFileSync(join(SERVER_SRC, p), 'utf8');

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) sources(p, out);
    else if (/\.ts$/.test(name) && !/\.test\.ts$/.test(name)) out.push(relative(SERVER_SRC, p));
  }
  return out;
}

const base: AdaptiveRetentionReceipt = {
  status: 'pruned',
  completedWork: 0,
  batches: 0,
  observations: 0,
  statisticsExpired: 0,
  membershipPending: false,
  handsScanned: 0,
  retirementPending: true,
  budgetReached: false,
};
const RECEIPTS: AdaptiveRetentionReceipt[] = [
  base,
  { ...base, retirementPending: false },
  { ...base, handsScanned: 249 },
  { ...base, handsScanned: 250 },
  { ...base, budgetReached: true },
  { ...base, membershipPending: true },
  { ...base, completedWork: 100 },
  { ...base, observations: 1000 },
  { ...base, statisticsExpired: 1000 },
  { ...base, batches: 100 },
  { status: 'unknown' },
  { status: 'unavailable' },
  { status: 'pruned', completedWork: 0, batches: 0, observations: 0 }, // a v1 receipt
];
const INCOMPLETE = new Set([3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);

describe('the horse journal retirement pace changes timing only', () => {
  it('its compiled default is today, registered as a live setting inside a bounded range', () => {
    expect(ADAPTIVE_RETIREMENT_PASS_GAP_COMPILED_MS).toBe(ADAPTIVE_RETIREMENT_BACKLOG_DELAY_MS);
    const spec = RUNTIME_SETTINGS_REGISTRY.find(
      (s) => s.key === ADAPTIVE_RETIREMENT_PASS_GAP_SETTING
    );
    expect(spec).toBeDefined();
    expect(spec!.compiledDefault).toBe(ADAPTIVE_RETIREMENT_PASS_GAP_COMPILED_MS);
    expect([spec!.kind, spec!.min, spec!.max]).toEqual([
      'integer',
      ADAPTIVE_RETIREMENT_PASS_GAP_MIN_MS,
      ADAPTIVE_RETIREMENT_PASS_GAP_MAX_MS,
    ]);
    expect(ADAPTIVE_RETIREMENT_PASS_GAP_MAX_MS).toBe(3_600_000);
  });

  it('never sooner, never holds back an unfinished pass, and at the default changes nothing', () => {
    for (const today of [1000, 5000, 60000])
      for (const gap of [1000, 1001, 30_000, 1_800_000, 3_600_000])
        RECEIPTS.forEach((r, i) => {
          const next = adaptiveRetentionNextDelayMs(today, r, gap);
          expect(next).toBeGreaterThanOrEqual(today);
          if (INCOMPLETE.has(i)) expect(next, `receipt ${i}`).toBe(today);
          else expect(next, `receipt ${i}`).toBe(Math.max(today, gap));
          expect(
            adaptiveRetentionNextDelayMs(today, r, ADAPTIVE_RETIREMENT_PASS_GAP_COMPILED_MS)
          ).toBe(today);
        });
  });

  it("reaches only the adaptive owner's next deadline", () => {
    const loop = read('services/horseAdaptiveJournal/loop.ts');
    // one read, inside the adaptive owner's nextPruneAt assignment
    expect(loop.match(/d\.retirementPassGapMs\?\.\(\)/g)).toHaveLength(1);
    expect(loop).toMatch(
      /nextPruneAt\[duePrune\] =\s*d\.now\(\) \+\s*\('retirementPending' in r\s*\? adaptiveRetentionNextDelayMs\(\s*todayDelay,\s*r,\s*d\.retirementPassGapMs\?\.\(\) \?\? ADAPTIVE_RETIREMENT_PASS_GAP_COMPILED_MS\s*\)\s*: todayDelay\);/
    );
    // the worker thread keeps it in memory only and hands it to the loop
    const worker = read('services/horseAdaptiveJournal/worker.ts');
    expect(worker).toContain('retirementPassGapMs: () => retirementPassGapMs,');
    // the owner posts exactly the number, nothing else
    const owner = read('services/HorseAdaptiveJournalWorker.ts');
    expect(owner).toContain(
      "owner.child.postMessage({ type: 'SETTINGS', retirementPassGapMs: gap });"
    );
    // nobody else in the engine reads it
    const readers = sources(SERVER_SRC).filter((p) =>
      /retirementPace(\.js)?'|minRetirementPassGapMs|retirementPassGapMs/.test(read(p))
    );
    expect(readers.sort()).toEqual(
      [
        'engine/runtimeSettings/registry.ts',
        'services/HorseAdaptiveJournalWorker.ts',
        'services/horseAdaptiveJournal/loop.ts',
        'services/horseAdaptiveJournal/retirementPace.ts',
        'services/horseAdaptiveJournal/worker.ts',
      ].sort()
    );
  });

  it('its module is a leaf with no transport', () => {
    const pace = read('services/horseAdaptiveJournal/retirementPace.ts');
    expect(pace).not.toMatch(/^\s*import\s/m);
    expect(pace).not.toMatch(/supabase|\.rpc\(|fetch\(|localStorage|writeFile/);
  });
});
