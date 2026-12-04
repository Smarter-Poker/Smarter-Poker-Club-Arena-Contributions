/**
 * LAW: A RE-RAISED FLOP FOLD IS CALLED ONLY AT ITS REALISED PRICE (PLO-OWNER lead-13 worker FLOP3B 2026-12-03,
 * omahaReraisedFlopFoldIsRealisedPrice, default OFF, read `=== true`).
 *
 * Two builds re-priced the re-raised flop folds with the flop verdict's model (omahaReraisedFlopFoldIsPriced v1 and
 * v2) and failed: the marginal calls were wrong through model error (the bettor's value share and the realization
 * factor), not sample error. This option asks no model: the fold every rule arrived at becomes a call only where the
 * hand's class (made type x draw x board texture x stack-to-pot band, own cards and the public board only) realised
 * above 0 by more than its SE in the Horses' own calls of people's re-raised flop wagers (the fitted table
 * HorseOmahaReraisedFlopRealisedPrice.data.ts).
 *
 * The laws: on real re-raised-pot flop decisions (tables and Lightning, fast look and second look) the option turns
 * folds into calls through the engine's own decide, exactly where the table calls; every change is a fold that
 * becomes a call (never a raise, never a new fold); a fold whose class the table does not call stands; off or
 * explicitly false nothing changes and its receipts never fire; PLO4 has no table (inert); the scope is PLO4/PLO5
 * cash, the flop, a re-raised pot; the table is the fitted one (every cell measured, deterministic).
 */
import { describe, expect, it } from 'vitest';
import type { Card } from '../types.js';
import { flopCapDecide, flopCapKey } from './HorseOmahaFlopPressureCap.test-support.js';
import { loadReraisedFlopFoldNodes } from './HorseOmahaReraisedFlopFold.test-support.js';
import { omahaPeoplePriorFlopPotOf } from './HorseOmahaPeoplePriorHidden.js';
import {
  omahaReraisedFlopMadeOf,
  omahaReraisedFlopRealisedCalls,
  omahaReraisedFlopRealisedCellOf,
  omahaReraisedFlopRealisedClassOf,
  omahaReraisedFlopRealisedInScope,
  omahaReraisedFlopSprOf,
  omahaReraisedFlopTextureOf,
} from './HorseOmahaReraisedFlopRealisedPrice.js';
import { OMAHA_RERAISED_FLOP_REALISED_TABLE } from './HorseOmahaReraisedFlopRealisedPrice.data.js';

const OPTION = 'omahaReraisedFlopFoldIsRealisedPrice';
const CALL = 'omaha_reraised_flop_realised_call';
const FOLD = 'omaha_reraised_flop_realised_fold';
/** measured on the fixture at build time: 9 changes per look (5 Lightning, 4 table), all PLO5 */
const MIN_CHANGED = 8;
const LOOKS = { fast: {}, second: { deepEquity: 6 } } as const;

const c = (s: string): Card =>
  ({
    rank: s[0],
    suit: ({ h: 'hearts', d: 'diamonds', c: 'clubs', s: 'spades' } as const)[s[1] as 'h'],
  }) as Card;
const cs = (s: string): Card[] => (s.match(/../g) ?? []).map(c);

function classOfNode(n: ReturnType<typeof loadReraisedFlopFoldNodes>[number]): string {
  const stack = n.player.stack;
  const paid = Math.min(n.gs.toCall ?? 0, stack);
  const deepest = Math.max(
    0,
    ...n.gs.players
      .filter((p) => p.seat !== n.player.seat && !p.is_folded && !p.is_sitting_out)
      .map((p) => p.stack)
  );
  return omahaReraisedFlopRealisedClassOf({
    hole: n.player.cards ?? [],
    board: n.gs.communityCards ?? [],
    behind: Math.min(stack - paid, deepest),
    potAfterCall: n.gs.pot + paid,
  });
}

describe('LAW: a re-raised flop fold is called only at its realised price', () => {
  const nodes = loadReraisedFlopFoldNodes();
  const runs = Object.entries(LOOKS).flatMap(([look, extra]) =>
    nodes.map((n) => ({
      n,
      look,
      off: flopCapDecide(n.player, n.gs, { ...n.opts, ...extra }),
      on: flopCapDecide(n.player, n.gs, { ...n.opts, ...extra, [OPTION]: true }),
    }))
  );
  const changedOf = (look: string) =>
    runs.filter((r) => r.look === look && flopCapKey(r.on.decision) !== flopCapKey(r.off.decision));

  it('the fixture is real re-raised-pot flop decisions facing a wager, tables and Lightning', () => {
    expect(nodes.length).toBeGreaterThanOrEqual(30);
    for (const n of nodes) {
      expect(n.gs.stage).toBe('flop');
      expect(omahaPeoplePriorFlopPotOf(n.gs.actionHistory)).toBe('reraised');
      expect(n.gs.toCall).toBeGreaterThan(0);
      for (const p of n.gs.players) if (p.seat !== n.player.seat) expect(p.cards).toBeUndefined();
    }
  });

  it('on, real folds become calls through the engine decide, fast and second look, tables and Lightning', () => {
    for (const look of Object.keys(LOOKS)) {
      const changed = changedOf(look);
      expect(changed.length).toBeGreaterThanOrEqual(MIN_CHANGED);
      expect(changed.some((r) => r.n.tag.includes('.lightning.'))).toBe(true);
      expect(changed.some((r) => r.n.tag.includes('.table.'))).toBe(true);
    }
  });

  it('every change is a fold that becomes a call where the table calls; a fold the table does not call stands', () => {
    for (const r of runs) {
      const changed = flopCapKey(r.on.decision) !== flopCapKey(r.off.decision);
      if (r.off.decision.action !== 'fold') {
        expect(changed).toBe(false);
        expect(r.on.fired.has(CALL) || r.on.fired.has(FOLD)).toBe(false);
        continue;
      }
      const calls = omahaReraisedFlopRealisedCalls(
        omahaReraisedFlopRealisedCellOf(String(r.n.gs.gameVariant).toLowerCase(), classOfNode(r.n))
      );
      expect(changed).toBe(calls);
      if (changed) {
        expect(['call', 'all_in']).toContain(r.on.decision.action);
        if (r.on.decision.action === 'all_in')
          expect(r.n.player.stack).toBeLessThanOrEqual((r.n.gs.toCall ?? 0) + 0.005);
        expect(r.on.fired.has(CALL)).toBe(true);
      } else expect(r.on.fired.has(CALL)).toBe(false);
    }
  });

  it('off or explicitly false, nothing changes and its receipts never fire', () => {
    for (const r of runs) {
      const extra = LOOKS[r.look as keyof typeof LOOKS];
      const f = flopCapDecide(r.n.player, r.n.gs, { ...r.n.opts, ...extra, [OPTION]: false });
      expect(flopCapKey(f.decision)).toBe(flopCapKey(r.off.decision));
      expect(f.fired.has(CALL) || f.fired.has(FOLD)).toBe(false);
      expect(r.off.fired.has(CALL) || r.off.fired.has(FOLD)).toBe(false);
    }
  });

  it('PLO4 has no table: the option is inert there', () => {
    expect(OMAHA_RERAISED_FLOP_REALISED_TABLE.plo4).toBeUndefined();
    for (const r of runs.filter((x) => x.n.tag.endsWith('.plo4')))
      expect(flopCapKey(r.on.decision)).toBe(flopCapKey(r.off.decision));
  });

  it('the table is the fitted one: every cell measured, finite, deterministic', () => {
    const t = OMAHA_RERAISED_FLOP_REALISED_TABLE.plo5!;
    const cells = Object.entries(t);
    expect(cells.length).toBeGreaterThanOrEqual(30);
    let calls = 0;
    for (const [k, cell] of cells) {
      expect(k).toMatch(
        /^(nuts|set|twopair|toppair|pair|air)\|(draw|nodraw)\|(paired|mono|open)\|(low|mid|high)$/
      );
      expect(Number.isFinite(cell.value) && cell.se > 0 && cell.n >= 0).toBe(true);
      if (omahaReraisedFlopRealisedCalls(cell)) calls++;
    }
    // the fit flips a minority of classes, not the cell
    expect(calls).toBeGreaterThan(0);
    expect(calls).toBeLessThan(cells.length / 2);
    // the largest fold class of the fit (top pair, no draw, open board, mid stack-to-pot) is not called
    expect(omahaReraisedFlopRealisedCalls(t['toppair|nodraw|open|mid'])).toBe(false);
  });

  it('the class key reads only the own cards and the public board', () => {
    expect(omahaReraisedFlopMadeOf(cs('AhQcJs9d8d'), cs('Kh7c2s'))).toBe('air');
    expect(omahaReraisedFlopMadeOf(cs('KcQcJs9d8d'), cs('Kh7c2s'))).toBe('toppair');
    expect(omahaReraisedFlopMadeOf(cs('QcQdJs9d8d'), cs('Kh7c2s'))).toBe('pair');
    expect(omahaReraisedFlopMadeOf(cs('QcQdJs9d8d'), cs('Th7c2s'))).toBe('toppair');
    expect(omahaReraisedFlopMadeOf(cs('Kc7dJs9d8d'), cs('Kh7c2s'))).toBe('twopair');
    expect(omahaReraisedFlopMadeOf(cs('7s7dJs9d8d'), cs('Kh7c2s'))).toBe('set');
    expect(omahaReraisedFlopMadeOf(cs('6s5dJsQdKd'), cs('8h7c4s'))).toBe('nuts');
    expect(omahaReraisedFlopTextureOf(cs('Kh7c7s'))).toBe('paired');
    expect(omahaReraisedFlopTextureOf(cs('Kh7h2h'))).toBe('mono');
    expect(omahaReraisedFlopTextureOf(cs('Kh7c2s'))).toBe('open');
    expect(omahaReraisedFlopSprOf(50, 100)).toBe('low');
    expect(omahaReraisedFlopSprOf(150, 100)).toBe('mid');
    expect(omahaReraisedFlopSprOf(300, 100)).toBe('high');
  });

  it('the scope: PLO4/PLO5 cash, the flop, a re-raised pot; nothing else', () => {
    const rr = [
      { stage: 'preflop', seat: 1, action: 'raise', amount: 3 },
      { stage: 'preflop', seat: 2, action: 'raise', amount: 10 },
      { stage: 'preflop', seat: 1, action: 'call', amount: 7 },
      { stage: 'flop', seat: 2, action: 'bet', amount: 20 },
    ];
    const sr = [rr[0]!, { stage: 'preflop', seat: 2, action: 'call', amount: 3 }, rr[3]!];
    const base = {
      enabled: true,
      tournament: false,
      variant: 'plo5',
      holeCount: 5,
      stage: 'flop',
      history: rr,
    };
    expect(omahaReraisedFlopRealisedInScope(base)).toBe(true);
    expect(omahaReraisedFlopRealisedInScope({ ...base, variant: 'plo4', holeCount: 4 })).toBe(true);
    expect(omahaReraisedFlopRealisedInScope({ ...base, enabled: false })).toBe(false);
    expect(omahaReraisedFlopRealisedInScope({ ...base, tournament: true })).toBe(false);
    expect(omahaReraisedFlopRealisedInScope({ ...base, stage: 'turn' })).toBe(false);
    expect(omahaReraisedFlopRealisedInScope({ ...base, variant: 'plo6', holeCount: 6 })).toBe(
      false
    );
    expect(omahaReraisedFlopRealisedInScope({ ...base, holeCount: 4 })).toBe(false);
    expect(omahaReraisedFlopRealisedInScope({ ...base, history: sr })).toBe(false);
  });
});
