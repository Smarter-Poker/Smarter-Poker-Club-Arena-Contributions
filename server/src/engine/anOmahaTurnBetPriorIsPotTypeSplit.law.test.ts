/**
 * LAW: A RE-RAISED POT'S TURN BET IS PRICED ON PEOPLE'S RE-RAISED-POT TURN BETS (PLO-OWNER lead-12 worker RR-TURN
 * 2026-12-01, omahaTurnBetPriorIsPotTypeSplit, default OFF, read `=== true`).
 *
 * The turn facing-bet price of a re-raised pot read one people cell per size pooled over every pot type and flop line,
 * and compared the bettor's pot-blind record with a people share in another unit. With the option a turn BET in a
 * re-raised pot is priced on people's shown turn bets of re-raised pots of the bettor's flop line and size (shrunk
 * toward the line-pooled re-raised cell), his record is read against people's share in the record's own unit, and on
 * a paired turn the non-boat realization is the measured river check-down share instead of 0.42. It only turns a
 * fold into a call.
 *
 * The laws: it ships dark; it keys only a PLO4 / PLO5 turn bet in a re-raised pot; the cell, the record reference and
 * the paired realization are the stated reads of the fitted people data; an average person's record leaves the cell
 * where it is (the unit law); off and false decide exactly as absent; on real audited Horse decisions (the deciding
 * Horse's own cards only), fast look and second look, tables and Lightning, it turns the served fold into a call where
 * the fixture says so and changes nothing else in any direction but fold -> call; single-raised pots and re-raised turn
 * bets after a flop wager (his or another player's) never change;
 * without its parent omahaFacingBetPriorIsPeopleMeasured it decides exactly as off. Replacing the option's gate with
 * false makes the real-node test fail.
 */
import { describe, expect, it } from 'vitest';
import { enableBrainTelemetry } from './BrainTelemetry.js';
import { omahaPeoplePriorShare } from './HorseOmahaFacingBetPeoplePrior.js';
import {
  OMAHA_TURN_POT_PAIRED_RIVER_DATA,
  OMAHA_TURN_POT_PRIOR_DATA,
} from './HorseOmahaTurnPotPrior.data.js';
import {
  OMAHA_TURN_POT_PRIOR_LINES,
  OMAHA_TURN_POT_PRIOR_POOL_BETS,
  omahaTurnPotCell,
  omahaTurnPotKeyOf,
  omahaTurnPotPairedRealization,
  omahaTurnPotRecordReference,
} from './HorseOmahaTurnPotPrior.js';
import {
  isCall,
  loadTurnPotNodes,
  TURN_POT_BASE,
  TURN_POT_ON,
  turnPotDecide,
} from './HorseOmahaTurnPotPrior.test-support.js';
import { OPTION_SWITCH_RELEASE_DEFAULT_OFF } from './HorseOptionSwitch.js';

const OPTION = 'omahaTurnBetPriorIsPotTypeSplit';
const pre = (seat: number, action: string, amount: number) => ({
  stage: 'preflop',
  seat,
  action,
  amount,
});
const flop = (seat: number, action: string, amount: number) => ({
  stage: 'flop',
  seat,
  action,
  amount,
});
const SINGLE = [pre(1, 'sb', 1), pre(2, 'bb', 2), pre(1, 'raise', 6), pre(2, 'call', 4)];
const RERAISED = [
  pre(1, 'sb', 1),
  pre(2, 'bb', 2),
  pre(1, 'raise', 6),
  pre(2, 'raise', 18),
  pre(1, 'call', 12),
];
const TURN_BET = { street: 'turn' as const, paid: 10, winnable: 20, rake: 0, twoStreet: true };
const keyOf = (n: { gs: { gameVariant?: unknown; actionHistory?: unknown } }, seat: number) =>
  omahaTurnPotKeyOf(
    String(n.gs.gameVariant ?? ''),
    'turn',
    false,
    n.gs.actionHistory as never,
    seat
  );

describe("LAW: a re-raised pot's turn bet is priced on people's re-raised-pot turn bets", () => {
  enableBrainTelemetry();

  it('ships dark: release default off', () => {
    expect(OPTION_SWITCH_RELEASE_DEFAULT_OFF).toContain(OPTION);
  });

  it('keys only a PLO4 / PLO5 turn bet in a re-raised pot after a CHECKED flop; a bet after a flop wager keeps the served price', () => {
    expect(OMAHA_TURN_POT_PRIOR_LINES).toEqual(['x']);
    expect(omahaTurnPotKeyOf('plo5', 'turn', false, RERAISED, 2)).toEqual({
      line: 'x',
      barrel: false,
    });
    expect(omahaTurnPotKeyOf('plo4', 'turn', false, RERAISED, 2)).toEqual({
      line: 'x',
      barrel: false,
    });
    // after his own flop wager (b) or another player's (c): the served price (the option over-called there in PLO5)
    expect(
      omahaTurnPotKeyOf('plo4', 'turn', false, [...RERAISED, flop(2, 'bet', 20)], 2)
    ).toBeNull();
    expect(
      omahaTurnPotKeyOf('plo5', 'turn', false, [...RERAISED, flop(1, 'bet', 20)], 2)
    ).toBeNull();
    expect(omahaTurnPotKeyOf('plo5', 'turn', true, RERAISED, 2)).toBeNull();
    expect(omahaTurnPotKeyOf('plo5', 'river', false, RERAISED, 2)).toBeNull();
    expect(omahaTurnPotKeyOf('plo5', 'flop', false, RERAISED, 2)).toBeNull();
    expect(omahaTurnPotKeyOf('plo5', 'turn', false, SINGLE, 2)).toBeNull();
    expect(omahaTurnPotKeyOf('plo6', 'turn', false, RERAISED, 2)).toBeNull();
    expect(omahaTurnPotKeyOf('nlh', 'turn', false, RERAISED, 2)).toBeNull();
  });

  it('the cell is the fitted re-raised line cell shrunk toward the line-pooled re-raised cell, and nothing else', () => {
    for (const w of ['hu', 'mw'] as const)
      for (const bucket of ['under40', 'mid', 'big'] as const)
        for (const line of ['x', 'b', 'c'] as const) {
          const l = OMAHA_TURN_POT_PRIOR_DATA[`${w}|${bucket}|${line}|reraised`];
          const a = OMAHA_TURN_POT_PRIOR_DATA[`${w}|${bucket}|all|reraised`]!;
          const P = Math.min(OMAHA_TURN_POT_PRIOR_POOL_BETS, a.n);
          const nl = l && l.share !== null ? l.n : 0;
          const c = omahaTurnPotCell(bucket, w === 'mw', { line, barrel: false });
          expect(c.n).toBe(nl + P);
          expect(c.share).toBeCloseTo(((nl ? l!.share! * nl : 0) + P * a.share!) / (nl + P), 9);
        }
    // 'over' reads 'big'
    expect(omahaTurnPotCell('over', false, { line: 'x', barrel: false })).toEqual(
      omahaTurnPotCell('big', false, { line: 'x', barrel: false })
    );
  });

  it('the people data are people-only fits with their n; hidden bets reported, never counted', () => {
    for (const [key, c] of Object.entries(OMAHA_TURN_POT_PRIOR_DATA)) {
      expect(key).toMatch(
        /^((hu|mw)\|(under40|mid|big|over|raise)\|(x|b|c|all)\|(limped|single|reraised)|ref\|(small|mid|big)\|(barrel|all))$/
      );
      // a key may hold only hidden bets (n 0): then it has no share and is never read as measured
      expect(c.n).toBeGreaterThanOrEqual(0);
      if (c.n === 0) expect(c.share).toBeNull();
      expect(c.hidden).toBeGreaterThanOrEqual(0);
    }
    // re-raised pots are bluffier than single-raised pots on the turn (the measured cause)
    expect(OMAHA_TURN_POT_PRIOR_DATA['hu|big|all|reraised']!.share!).toBeGreaterThan(
      OMAHA_TURN_POT_PRIOR_DATA['hu|big|all|single']!.share!
    );
  });

  it("the unit law: an average person's record (people's own share in the record's unit) leaves the cell where it is", () => {
    for (const barrel of [false, true])
      for (const potFrac of [0.3, 0.6, 1]) {
        const ref = omahaTurnPotRecordReference(potFrac, barrel)!;
        expect(ref).toBeGreaterThan(0);
        const input = {
          ...TURN_BET,
          potFrac,
          isRaise: false,
          multiway: false,
          turnPot: { line: 'b' as const, barrel },
        };
        const none = omahaPeoplePriorShare({ ...input, record: null })!;
        const average = omahaPeoplePriorShare({
          ...input,
          record: { shown: 400, value: 400 * (1 - ref) },
        })!;
        expect(average.share).toBeCloseTo(none.share, 6);
        expect(average.shown).toBe(400);
      }
  });

  it('without the key the share is exactly the served one; a raise and the river never read it', () => {
    for (const potFrac of [0.3, 0.6, 1]) {
      const base = { ...TURN_BET, potFrac, isRaise: false, multiway: false, record: null };
      expect(omahaPeoplePriorShare({ ...base, turnPot: null })).toEqual(
        omahaPeoplePriorShare(base)
      );
      const raise = { ...base, isRaise: true };
      expect(omahaPeoplePriorShare({ ...raise, turnPot: { line: 'x', barrel: false } })).toEqual(
        omahaPeoplePriorShare(raise)
      );
      const river = { ...base, street: 'river' as const, twoStreet: false };
      expect(omahaPeoplePriorShare({ ...river, turnPot: { line: 'x', barrel: false } })).toEqual(
        omahaPeoplePriorShare(river)
      );
    }
  });

  it('the paired-turn realization is the measured re-raised check-down share shrunk toward every pot type', () => {
    const r = OMAHA_TURN_POT_PAIRED_RIVER_DATA['paired|reraised']!;
    const a = OMAHA_TURN_POT_PAIRED_RIVER_DATA['paired|all']!;
    const P = Math.min(OMAHA_TURN_POT_PRIOR_POOL_BETS, a.n);
    expect(omahaTurnPotPairedRealization()).toBeCloseTo(
      (r.n * r.checkDown! + P * a.checkDown!) / (r.n + P),
      9
    );
  });

  const nodes = loadTurnPotNodes();
  const calls = nodes.filter((n) => n.tag === 'call');

  it('the fixture holds real re-raised turn decisions where the option calls, tables and Lightning, both games, and controls', () => {
    expect(calls.length).toBeGreaterThanOrEqual(12);
    expect(calls.some((n) => n.lightning) && calls.some((n) => !n.lightning)).toBe(true);
    expect(new Set(nodes.map((n) => n.gv))).toEqual(new Set(['plo4', 'plo5']));
    expect(nodes.filter((n) => n.tag === 'same').length).toBeGreaterThanOrEqual(8);
    expect(nodes.filter((n) => n.tag === 'sr').length).toBeGreaterThanOrEqual(4);
    expect(nodes.filter((n) => n.tag === 'bline').length).toBeGreaterThanOrEqual(8);
    for (const n of nodes)
      for (const p of n.gs.players ?? [])
        if (p.seat !== n.player.seat) expect(p.cards ?? []).toEqual([]);
  });

  for (const second of [false, true]) {
    const look = second ? 'second look' : 'fast look';
    it(`off (${look}): false decides exactly as absent, and no option receipt fires`, () => {
      for (const n of nodes) {
        const a = turnPotDecide(n, TURN_POT_BASE, second);
        const b = turnPotDecide(n, { ...TURN_POT_BASE, [OPTION]: false }, second);
        expect(b.decision.action).toBe(a.decision.action);
        expect(b.decision.amount).toBe(a.decision.amount);
        expect([...a.fired, ...b.fired].some((k) => k.startsWith('omaha_turn_pot_'))).toBe(false);
      }
    }, 600_000);

    it(`on (${look}): on the real re-raised turn folds of the fixture the option calls, with its receipt`, () => {
      for (const n of calls) {
        const off = turnPotDecide(n, TURN_POT_BASE, second);
        const on = turnPotDecide(n, TURN_POT_ON, second);
        expect(off.decision.action).toBe('fold');
        expect(isCall(on.decision, n)).toBe(true);
        expect(on.fired.has('omaha_turn_pot_prior_call')).toBe(true);
      }
    }, 600_000);

    it(`on (${look}): every change is a fold that becomes a call; single-raised pots and bets after a flop wager never change`, () => {
      for (const n of nodes) {
        const off = turnPotDecide(n, TURN_POT_BASE, second);
        const on = turnPotDecide(n, TURN_POT_ON, second);
        if (n.tag === 'sr' || n.tag === 'bline') {
          expect(on.decision.action).toBe(off.decision.action);
          expect(on.decision.amount).toBe(off.decision.amount);
          expect([...on.fired].some((k) => k.startsWith('omaha_turn_pot_'))).toBe(false);
          continue;
        }
        if (
          on.decision.action !== off.decision.action ||
          on.decision.amount !== off.decision.amount
        ) {
          expect(off.decision.action).toBe('fold');
          expect(isCall(on.decision, n)).toBe(true);
        }
      }
    }, 600_000);
  }

  it('pair: without omahaFacingBetPriorIsPeopleMeasured the option decides exactly as off', () => {
    const noParent = { ...TURN_POT_BASE, omahaFacingBetPriorIsPeopleMeasured: false };
    for (const n of calls) {
      const off = turnPotDecide(n, noParent);
      const on = turnPotDecide(n, { ...noParent, [OPTION]: true });
      expect(on.decision.action).toBe(off.decision.action);
      expect([...on.fired].some((k) => k.startsWith('omaha_turn_pot_'))).toBe(false);
    }
  }, 600_000);

  it('the key is read from public actions only (no identity, no hole card)', () => {
    for (const n of calls) {
      const bettor = [...(n.gs.actionHistory ?? [])]
        .reverse()
        .find(
          (a: { stage?: unknown; action?: string }) =>
            String(a.stage) === 'turn' && ['bet', 'all_in'].includes(String(a.action))
        );
      expect(bettor).toBeDefined();
      expect(keyOf(n, (bettor as { seat: number }).seat)).not.toBeNull();
    }
  });
});
