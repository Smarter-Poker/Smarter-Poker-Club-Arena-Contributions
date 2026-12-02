/**
 * LAW: A RE-RAISED-POT FLOP FOLD IS PRICED (PLO-OWNER lead-12 worker RR-FLOP 2026-12-01, omahaReraisedFlopFoldIsPriced,
 * default OFF, read `=== true`).
 *
 * In re-raised PLO4/PLO5 cash pots the flop folds facing a person's wager came from four branches that never price the
 * later streets (the reference check's flat realization, the committed stack-off bar on the capped sampler equity,
 * the categorical paired-board fold, the priced flop cap); the calls in that cell realised +69.9 +/- 14.3 bb (n 274).
 * With the option on, such a fold is priced once more by the flop facing-bet verdict against the bettor's non-value
 * share from his own record -> people's re-raised flop wagers of this size and field -> the balanced share, and the
 * Horse calls where that verdict calls.
 *
 * The laws: on real re-raised-pot flop decisions (tables and Lightning, fast look and second look) the option turns
 * folds into calls through the engine's own decide; every change is a fold that becomes a call (never a raise, never a
 * call that becomes a fold); off or explicitly false nothing changes and its receipts never fire; the scope is PLO4/PLO5
 * cash, the flop, a re-raised pot; an average person's record leaves people's re-raised cell where it is (his record
 * has no pot type and is read in its own unit); no identity input.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { flopCapDecide, flopCapKey } from './HorseOmahaFlopPressureCap.test-support.js';
import { loadReraisedFlopFoldNodes } from './HorseOmahaReraisedFlopFold.test-support.js';
import {
  omahaReraisedFlopCallEdgeSe,
  omahaReraisedFlopFoldIsHeadsUp,
  omahaReraisedFlopFoldIsPricedInScope,
  omahaReraisedFlopPeopleShare,
} from './HorseOmahaReraisedFlopFoldPriced.js';
import { omahaPeopleFlopCell } from './HorseOmahaFacingBetPeoplePrior.js';
import { omahaPeoplePriorFlopPotOf } from './HorseOmahaPeoplePriorHidden.js';

const OPTION = 'omahaReraisedFlopFoldIsPriced';
const CALL = 'omaha_reraised_flop_fold_priced_call';
const FOLD = 'omaha_reraised_flop_fold_priced_fold';
const MIN_CHANGED = 10;
const LOOKS = { fast: {}, second: { deepEquity: 6 } } as const;

describe('LAW: a re-raised-pot flop fold is priced against people', () => {
  const nodes = loadReraisedFlopFoldNodes();
  const runs = Object.entries(LOOKS).flatMap(([look, extra]) =>
    nodes.map((n) => ({
      n,
      look,
      off: flopCapDecide(n.player, n.gs, { ...n.opts, ...extra }),
      on: flopCapDecide(n.player, n.gs, { ...n.opts, ...extra, [OPTION]: true }),
    }))
  );

  it('the fixture is real re-raised-pot flop decisions facing a wager, tables and Lightning, PLO4 and PLO5', () => {
    expect(nodes.length).toBeGreaterThanOrEqual(30);
    for (const n of nodes) {
      expect(n.gs.stage).toBe('flop');
      expect(omahaPeoplePriorFlopPotOf(n.gs.actionHistory)).toBe('reraised');
      expect(n.gs.toCall).toBeGreaterThan(0);
      // only the deciding Horse's own cards are in the state
      for (const p of n.gs.players) if (p.seat !== n.player.seat) expect(p.cards).toBeUndefined();
    }
    expect(nodes.some((n) => n.tag.includes('.lightning.'))).toBe(true);
    expect(nodes.some((n) => n.tag.includes('.table.'))).toBe(true);
  });

  it('on, real folds become calls through the engine decide, in the fast look and the second look', () => {
    for (const look of Object.keys(LOOKS)) {
      const changed = runs.filter(
        (r) => r.look === look && flopCapKey(r.on.decision) !== flopCapKey(r.off.decision)
      );
      expect(changed.length).toBeGreaterThanOrEqual(MIN_CHANGED);
    }
    // the option acts on Lightning too
    expect(
      runs.some(
        (r) =>
          r.n.tag.includes('.lightning.') &&
          flopCapKey(r.on.decision) !== flopCapKey(r.off.decision)
      )
    ).toBe(true);
  });

  it('every change is a fold that becomes a call (or the whole-stack call); never a raise, never a new fold', () => {
    let changed = 0;
    for (const r of runs) {
      if (flopCapKey(r.on.decision) === flopCapKey(r.off.decision)) continue;
      changed++;
      expect(r.off.decision.action).toBe('fold');
      expect(['call', 'all_in']).toContain(r.on.decision.action);
      if (r.on.decision.action === 'all_in')
        expect(r.n.player.stack).toBeLessThanOrEqual((r.n.gs.toCall ?? 0) + 0.005);
      expect(r.on.fired.has(CALL)).toBe(true);
    }
    expect(changed).toBeGreaterThan(0);
    // a decision that is not a fold is never touched, and the price is read only for a fold
    for (const r of runs.filter((x) => x.off.decision.action !== 'fold')) {
      expect(flopCapKey(r.on.decision)).toBe(flopCapKey(r.off.decision));
      expect(r.on.fired.has(CALL) || r.on.fired.has(FOLD)).toBe(false);
    }
  });

  it('off or explicitly false, nothing changes and its receipts never fire', () => {
    for (const r of runs.filter((_, i) => i % 2 === 0)) {
      const extra = LOOKS[r.look as keyof typeof LOOKS];
      const f = flopCapDecide(r.n.player, r.n.gs, { ...r.n.opts, ...extra, [OPTION]: false });
      expect(flopCapKey(f.decision)).toBe(flopCapKey(r.off.decision));
      expect(f.fired.has(CALL) || f.fired.has(FOLD)).toBe(false);
      expect(r.off.fired.has(CALL) || r.off.fired.has(FOLD)).toBe(false);
    }
  });

  it('the field scope (horse.reraisedFlopFoldField = 1): heads-up changes stay, a multiway spot decides as off', () => {
    let hu = 0;
    let mw = 0;
    for (const r of runs) {
      if (flopCapKey(r.on.decision) === flopCapKey(r.off.decision)) continue;
      const extra = LOOKS[r.look as keyof typeof LOOKS];
      const scoped = flopCapDecide(r.n.player, r.n.gs, {
        ...r.n.opts,
        ...extra,
        [OPTION]: true,
        omahaReraisedFlopFoldField: 1,
      });
      if (omahaReraisedFlopFoldIsHeadsUp(r.n.player, r.n.gs)) {
        hu++;
        expect(flopCapKey(scoped.decision)).toBe(flopCapKey(r.on.decision));
      } else {
        mw++;
        expect(flopCapKey(scoped.decision)).toBe(flopCapKey(r.off.decision));
        expect(scoped.fired.has(CALL) || scoped.fired.has(FOLD)).toBe(false);
      }
    }
    expect(hu).toBeGreaterThan(0);
    expect(mw).toBeGreaterThan(0);
  });

  it('the scope: PLO4/PLO5 cash, the flop, a re-raised pot; nothing else', () => {
    const rr = [
      { stage: 'preflop', seat: 1, action: 'raise', amount: 3 },
      { stage: 'preflop', seat: 2, action: 'raise', amount: 10 },
      { stage: 'preflop', seat: 1, action: 'call', amount: 7 },
      { stage: 'flop', seat: 2, action: 'bet', amount: 20 },
    ];
    const ok = {
      enabled: true,
      tournament: false,
      variant: 'plo5',
      holeCount: 5,
      stage: 'flop',
      history: rr,
    };
    expect(omahaReraisedFlopFoldIsPricedInScope(ok)).toBe(true);
    expect(omahaReraisedFlopFoldIsPricedInScope({ ...ok, variant: 'plo4', holeCount: 4 })).toBe(
      true
    );
    expect(omahaReraisedFlopFoldIsPricedInScope({ ...ok, enabled: false })).toBe(false);
    expect(omahaReraisedFlopFoldIsPricedInScope({ ...ok, tournament: true })).toBe(false);
    for (const stage of ['preflop', 'turn', 'river'])
      expect(omahaReraisedFlopFoldIsPricedInScope({ ...ok, stage })).toBe(false);
    for (const [variant, holeCount] of [
      ['plo6', 6],
      ['plo5', 4],
      ['holdem', 2],
      ['plo8', 4],
    ] as const)
      expect(omahaReraisedFlopFoldIsPricedInScope({ ...ok, variant, holeCount })).toBe(false);
    // a single-raised or limped pot is out of scope (the single-raised flop calls realised about zero)
    expect(omahaReraisedFlopFoldIsPricedInScope({ ...ok, history: [rr[0]!, rr[2]!, rr[3]!] })).toBe(
      false
    );
    expect(omahaReraisedFlopFoldIsPricedInScope({ ...ok, history: [rr[3]!] })).toBe(false);
  });

  it("the bettor range: his record is read in its own pot-blind unit, so an average person's record leaves people's re-raised cell where it is", () => {
    const base = {
      game: 'plo5' as const,
      multiway: false,
      potFrac: 0.9,
      isRaise: false,
      paid: 50,
      winnable: 150,
      rake: 0.03,
      final: false,
    };
    const none = omahaReraisedFlopPeopleShare({ ...base, record: null })!;
    expect(none.peopleN).toBeGreaterThan(0);
    expect(none.share).toBeCloseTo(none.prior, 9);
    const unit = omahaPeopleFlopCell(base.potFrac, false, false, null).nonTop20!;
    const shown = 200;
    const average = omahaReraisedFlopPeopleShare({
      ...base,
      record: { shown, value: shown * (1 - unit) },
    })!;
    expect(average.share).toBeCloseTo(none.share, 9);
    // a bettor whose shown wagers are all strong is priced tighter; one who shows weak wagers, looser
    const tight = omahaReraisedFlopPeopleShare({ ...base, record: { shown, value: shown } })!;
    const loose = omahaReraisedFlopPeopleShare({ ...base, record: { shown, value: 0 } })!;
    expect(tight.share).toBeLessThan(none.share);
    expect(loose.share).toBeGreaterThan(none.share);
    // the multiway cell is its own cell; a raise reads no record
    const mw = omahaReraisedFlopPeopleShare({ ...base, multiway: true, record: null })!;
    expect(mw.people).not.toBe(none.people);
    const raise = omahaReraisedFlopPeopleShare({
      ...base,
      isRaise: true,
      record: { shown, value: 0 },
    })!;
    expect(raise.shown).toBe(0);
  });

  it('v2: the call edge is tested against the measurement error built from the n of what it reads', () => {
    const base = {
      ev: 20,
      paid: 50,
      winnable: 150,
      rake: 0.03,
      realization: 0.7,
      modelRealization: 0.8,
      later: 1,
      treePriced: false,
      final: false,
      vsValue: 0.25,
      vsOther: 0.55,
      bluffShare: 0.4,
      samples: 400,
      fitN: 800,
      peopleShare: 0.4,
      peopleN: 300,
    };
    const se = omahaReraisedFlopCallEdgeSe(base);
    expect(se).toBeGreaterThan(0);
    expect(Number.isFinite(se)).toBe(true);
    // fewer measurements, more error: each input's n moves it, and nothing else does
    expect(omahaReraisedFlopCallEdgeSe({ ...base, peopleN: 30 })).toBeGreaterThan(se);
    expect(omahaReraisedFlopCallEdgeSe({ ...base, fitN: 50 })).toBeGreaterThan(se);
    expect(omahaReraisedFlopCallEdgeSe({ ...base, samples: 40 })).toBeGreaterThan(se);
    // a final call has no later street: the realization term is absent
    expect(omahaReraisedFlopCallEdgeSe({ ...base, final: true })).toBeLessThan(
      omahaReraisedFlopCallEdgeSe({ ...base, final: false, realization: 1, modelRealization: 1 })
    );
    // in the engine, every changed decision passed the test (no call inside the error)
    for (const r of runs) {
      if (flopCapKey(r.on.decision) === flopCapKey(r.off.decision)) continue;
      expect(r.on.fired.has('omaha_reraised_flop_fold_priced_inside_error')).toBe(false);
    }
  });

  it('source law: the option reads no identity', () => {
    const mod = readFileSync(join(__dirname, 'HorseOmahaReraisedFlopFoldPriced.ts'), 'utf8');
    expect(mod).not.toMatch(
      /is_human|isHuman|is_bot|isBot|is_horse|isHorse|username|omahaOpponentKindOf/
    );
    const logic = readFileSync(join(__dirname, 'HorseLogic.ts'), 'utf8');
    const i = logic.indexOf('opts.omahaReraisedFlopFoldIsPriced !== true');
    expect(i).toBeGreaterThan(0);
    const site = logic.slice(i, logic.indexOf('\n}\n', i));
    expect(site).not.toMatch(/is_human|isHuman|is_bot|isBot|is_horse|isHorse|user_id|username/);
  });
});
