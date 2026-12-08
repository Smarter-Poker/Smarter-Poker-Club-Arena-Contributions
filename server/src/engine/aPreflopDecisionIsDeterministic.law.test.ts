/**
 * LAW: NO PREFLOP COIN FLIPS (PLO-OWNER lead-14 lane PREFLOPROLL 2026-12-04; owner 2026-12-03 "there must NEVER be
 * random coin flips; every decision decided by math"; preflopDecisionIsDeterministic, default OFF). On real people-present
 * cash preflop decisions in PLO4, PLO5 and NLH (tables and Lightning; the deciding Horse's own cards only), fast look and
 * second look:
 * - off (absent or false): the same decision and no option receipt;
 * - on: the SAME node gives the SAME action and size on every run (five different strategy-stream seeds), and no
 *   draw reaches HorsePreflop's refusing sentinel; every decision names the sites it decided
 *   (preflop_deterministic_<priced|unjittered|size|unpriced>_*), and the option changes real decisions (not bypassed);
 * - the sites: every in-scope census site is listed with its kind, the out-of-scope ones are named, and the source
 *   holds no class-A preflop draw outside the option's off arm (HorsePreflop.ts: no bare rand(); HorseLogic.ts: the
 *   glue's draws, the size handoffs, the pot-limit raise and the VPIP-floor call all go through the option's branch).
 * A return of any site to a draw, or the Monte Carlo back on the live stream, fails these tests.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  decisionKey,
  loadPreflopDeterministicNodes,
  preflopDeterministicDecide,
} from './HorsePreflopDecisionIsDeterministic.test-support.js';
import {
  PREFLOP_DETERMINISTIC_OUT_OF_SCOPE,
  PREFLOP_DETERMINISTIC_SITES,
  preflopDeterministicRefusedDraws,
  resetPreflopDeterministicRefusedDraws,
} from './HorsePreflopDeterministic.js';

const ON = { preflopDecisionIsDeterministic: true };
const SEEDS = [1, 7, 42, 99, 123];
const LOOKS = [false, true];
const RECEIPT = /^preflop_deterministic_(priced|unjittered|size|unpriced)_/;

describe('LAW: no preflop coin flips (PLO4 / PLO5 / NLH cash)', () => {
  const nodes = loadPreflopDeterministicNodes();
  const games = ['plo4', 'plo5', 'nlh'] as const;

  it('the fixture holds every game, tables and Lightning, and the draw sites', () => {
    for (const g of games) {
      const ns = nodes.filter((n) => n.gv === g);
      expect(ns.length).toBeGreaterThanOrEqual(80);
      expect(ns.some((n) => n.lightning) && ns.some((n) => !n.lightning)).toBe(true);
      expect(ns.some((n) => n.tag === 'flip')).toBe(true);
      expect(ns.some((n) => n.tag === 'size')).toBe(true);
    }
    expect(nodes.some((n) => n.tag === 'band')).toBe(true);
    expect(nodes.some((n) => n.tag === 'bluff')).toBe(true);
  });

  it('off: false decides exactly as absent, with no option receipt', () => {
    for (const n of nodes)
      for (const seed of [1, 42]) {
        const a = preflopDeterministicDecide(n, {}, seed);
        const b = preflopDeterministicDecide(n, { preflopDecisionIsDeterministic: false }, seed);
        expect(decisionKey(b.decision)).toBe(decisionKey(a.decision));
        expect([...a.fired, ...b.fired].some((k) => k.startsWith('preflop_deterministic_'))).toBe(
          false
        );
      }
  }, 600_000);

  for (const second of LOOKS)
    it(`on (${second ? 'second' : 'fast'} look): the same node gives the same action and size on every run, no draw decides`, () => {
      resetPreflopDeterministicRefusedDraws();
      const changed = new Map<string, number>();
      for (const n of nodes) {
        const keys = new Set<string>();
        let named = false;
        for (const seed of SEEDS) {
          const r = preflopDeterministicDecide(n, ON, seed, second);
          keys.add(decisionKey(r.decision));
          if ([...r.fired].some((k) => RECEIPT.test(k))) named = true;
        }
        expect({ node: n.k, gv: n.gv, tag: n.tag, keys: [...keys] }).toEqual({
          node: n.k,
          gv: n.gv,
          tag: n.tag,
          keys: [...keys].slice(0, 1),
        });
        expect(named).toBe(true);
        const offKeys = new Set(
          SEEDS.slice(0, 3).map((s) =>
            decisionKey(preflopDeterministicDecide(n, {}, s, second).decision)
          )
        );
        if (offKeys.size > 1 || !offKeys.has([...keys][0]!))
          changed.set(n.gv, (changed.get(n.gv) ?? 0) + 1);
      }
      expect(preflopDeterministicRefusedDraws()).toBe(0);
      // the option is not bypassed: it changes real decisions in every game (the coin flips it removes)
      for (const g of games) expect(changed.get(g) ?? 0).toBeGreaterThan(0);
    }, 900_000);

  it('the sites: every in-scope census site has its kind; the out-of-scope sites are named', () => {
    expect(Object.keys(PREFLOP_DETERMINISTIC_SITES).length).toBe(20);
    for (const v of Object.values(PREFLOP_DETERMINISTIC_SITES))
      expect(['priced', 'unjittered', 'size', 'unpriced']).toContain(v.kind);
    expect(Object.keys(PREFLOP_DETERMINISTIC_OUT_OF_SCOPE).sort()).toEqual(
      [
        'LEGACY-preflop',
        'LEGACY-preflop-size',
        'NASH-call',
        'NASH-call2',
        'NASH-push',
        'PRR-hash',
      ].sort()
    );
  });

  it('the source: no class-A preflop draw outside the option off arm', () => {
    const code = (f: string) =>
      readFileSync(join(__dirname, f), 'utf8')
        .split('\n')
        .map((l) => l.replace(/\/\/.*$/, ''))
        .filter((l) => !/^\s*\*/.test(l) && !/^\s*\/\*\*/.test(l));
    // HorsePreflop.ts: every rand() is the off arm of a `det` branch, the size helper's off arm, or ploRaiseTo's body
    const pf = code('HorsePreflop.ts').filter((l) => /\brand\(\)/.test(l));
    for (const l of pf)
      expect(
        /^\s*: rand\(\)/.test(l) ||
          /: rand\(\) </.test(l) ||
          /if \(!det\) return rand\(\);/.test(l) ||
          /const frac = shade \+ rand\(\) \* \(1 - shade\);/.test(l),
        l
      ).toBe(true);
    const pfSrc = readFileSync(join(__dirname, 'HorsePreflop.ts'), 'utf8');
    // the PLO 3-bet mix: the hash is read on the off arm only
    expect(pfSrc.split('ctx.plo3BetRoll').length - 1).toBe(1);
    expect(pfSrc).toContain('return preflopEliteMixFires(ctx.plo3BetQuantile ?? 0, mix,');
    // the pot-limit raise under the option is the pot
    expect(pfSrc).toMatch(/det\.note\('PLO-pf-raise-size'\);\n\s+return potRaiseTo;/);
    // HorseLogic.ts: the glue's draws and handoffs go through the option's branch
    const lg = readFileSync(join(__dirname, 'HorseLogic.ts'), 'utf8');
    const glue = lg.slice(
      lg.indexOf('private static decidePreflopV7Glue('),
      lg.indexOf('private static decidePreflop(', lg.indexOf('private static decidePreflopV7Glue('))
    );
    expect(glue).toContain(
      "? (notePreflopDeterministic('V7-strength-jitter'), 0)\n      : opts.horseCoreEvIsDeterministic === true\n        ? 0\n        : fastRandom() * 0.06 - 0.03;"
    );
    expect(glue).toContain('const callIt = pfDet\n');
    expect(glue).toContain('rand: pfDet ? preflopDeterministicRefusedRand : fastRandom,');
    expect(glue).toContain('plo3BetQuantile: preflopEliteClassQuantile(');
    const glueDraws = glue
      .split('\n')
      .filter((l) => /fastRandom\(\)/.test(l) && !/^\s*\/\//.test(l))
      .map((l) => l.trim());
    for (const l of glueDraws)
      expect(
        l.startsWith(': fastRandom() * 0.06 - 0.03') ||
          l.startsWith('? fastRandom() < 0.5 + gap38 / 0.03') ||
          // NLH tournaments only (out of scope, named)
          /fastRandom\(\) < (nashCall|pushProb|callProb)/.test(l),
        l
      ).toBe(true);
    expect(lg).toContain("rand: preflopSizeRand('NLH-open-size'),");
    expect(lg).toContain("rand: preflopSizeRand('NLH-3bet-size'),");
    expect(lg).toMatch(
      /if \(preflopDeterministicFrame !== null\) \{\n\s+notePreflopDeterministic\('PLO-pf-raise-size'\);\n\s+return potTo;/
    );
    expect(lg).toContain('vpipFloorCallDown(decision, player, gs, vpipFloorCallRand())');
    expect(lg).toContain('seedFastRandom(preflopNodeSeed(player, gameState));');
  });
});
