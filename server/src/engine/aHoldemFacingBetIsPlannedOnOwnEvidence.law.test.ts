/**
 * LAW: holdemFacingBetIsPlannedOnOwnEvidence PRICES THE TURN CALL WITH THE RIVER PLAYED, ACTS ONLY ON A BETTOR'S OWN
 * EVIDENCE AND ONLY THE WAY IT POINTS (PLO lead-16 holdem-honest-v2, 2026-12-08; root cause
 * docs/horse-root-causes.d/holdem-facing-bet-turn-call-priced-as-a-showdown-on-population.md).
 *
 * Its predecessor holdemFacingBetIsTwoSidedAndRecencyPriced, graded 2026-12-08 (PR #12972), turned 20 of its 26 turn
 * changes on real people into fold -> call: (a) its turn call was priced as a showdown (no river betting) unless another
 * option's switch was on, and (b) it acted on unread bettors from people's population cell. Guards (each proven to fail
 * with its fix removed, lane LOG holdem-honest-v2):
 *  G-a the class plan equals the reference plan (HorseHoldemTurnRiverPlan) on random spots;
 *  G-b against an honest bettor a turn bluff-catcher that a showdown price would call is folded, because the plan
 *      prices his river barrel (the decision follows the plan, not the showdown);
 *  G-c an unread bettor: every decision is the live one, and the option says so (_unread);
 *  G-d direction: against the honest bettor no fold becomes a call; against the loose bettor no call becomes a fold;
 *  plus: two-way threshold at P = 0.75, a HUD signal never narrows the error, tournaments and the switch off untouched,
 *  never a raise, per-hand receipts registered.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { drainFires, enableBrainTelemetry, withDecisionFireScope } from './BrainTelemetry.js';
import { seedFastRandom } from './HorseEval.js';
import { holdemBetReadReset } from './HorseHoldemBetRead.js';
import {
  HOLDEM_OWN_EVIDENCE_Z,
  holdemOwnEvidenceDirection,
  holdemOwnEvidenceRiverTakes,
  holdemOwnEvidenceShares,
  holdemOwnEvidenceShifted,
  holdemTurnPlanCells,
  holdemTurnPlanCellsValue,
} from './HorseHoldemFacingBetOwnEvidence.js';
import {
  HONEST,
  LOOSE,
  T0,
  cards,
  ownEvidenceHudPacket,
  ownEvidenceSpot,
  type Spot,
} from './HorseHoldemFacingBetOwnEvidence.test-support.js';
import {
  HOLDEM_TURN_FACING_BET_OWN_PRIOR_BETS,
  type HoldemFacingBetPrice,
} from './HorseHoldemFacingBetPeoplePrior.js';
import {
  holdemTurnFacingWagerPeopleShares,
  holdemTurnFacingWagerRegionEquities,
} from './HorseHoldemFacingBetTwoSided.js';
import { holdemTurnRiverPlanTurnPrice } from './HorseHoldemTurnRiverPlan.js';
import { HAND_OPTION_RULE_RECEIPTS } from './HorseHandOptionReceipts.js';
import { HorseLogic } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import {
  HUD_PACKET_VERSION,
  clearDecisionHud,
  installDecisionHud,
} from './opponentHud/OpponentHud.js';
import { HUD_PROFILE_VERSION } from './opponentHud/OpponentHudProfile.js';

const OPTION = 'holdemFacingBetIsPlannedOnOwnEvidence';
const decide = (s: Spot, on: boolean | undefined, extra: Record<string, unknown> = {}) => {
  HorseMind.reset();
  seedFastRandom(11);
  return withDecisionFireScope(() =>
    HorseLogic.decide(structuredClone(s.hero), structuredClone(s.gs), 'balanced', {}, {
      mind: true,
      telemetry: true,
      decisionTimeMs: T0,
      holdemRiverFacingBetPriorIsPeopleMeasured: true,
      ...(on === undefined ? {} : { [OPTION]: on }),
      ...extra,
    } as never)
  );
};
/** the action and its size (a decision also carries timing and diagnostics that are not the decision) */
const act = (d: { action: string; amount?: number }) => ({
  action: d.action,
  amount: d.amount ?? null,
});
const own = (fired: ReadonlySet<string>) =>
  [...fired].filter((f) => f.startsWith('holdem_own_evidence_')).sort();

const BOARDS = ['Kh9h4c2h7s', 'Qd8d3s2c5h', 'Ts7s6d2s9c', 'AcJh5h3d8c', 'KsQc7c4c2d', '9d8c5s3h2h'];
const HOLES = ['Ah5d', 'Jc9c', '8s8d', 'QhTh', '6c6s', 'Kd3d', 'AdQs', 'Ts9s', 'Kc8c', 'As4s'];
function spotsAgainst(villainId: string): Spot[] {
  const out: Spot[] = [];
  for (const board of BOARDS)
    for (const hole of HOLES) {
      const used = new Set([...(board.match(/../g) ?? []), ...(hole.match(/../g) ?? [])]);
      if (used.size !== 7) continue;
      for (const line of ['x', 'b', 'c'] as const)
        for (const street of ['turn', 'river'] as const)
          for (const raise of [false, true])
            out.push(ownEvidenceSpot({ villainId, hole, board, street, line, raise, depth: 150 }));
    }
  return out;
}

afterEach(() => {
  drainFires();
  holdemBetReadReset();
  clearDecisionHud();
  HorseMind.reset();
});

describe('LAW: holdemFacingBetIsPlannedOnOwnEvidence', () => {
  enableBrainTelemetry();

  it('G-a: the turn plan by classes equals the reference plan (HorseHoldemTurnRiverPlan) on random spots', () => {
    const SU = ['c', 'd', 'h', 's'];
    const RK = '23456789TJQKA';
    let seed = 20261208;
    const rnd = () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 4294967296;
    let compared = 0;
    for (let it = 0; it < 120; it++) {
      const deck: string[] = [];
      for (const r of RK) for (const s of SU) deck.push(r + s);
      for (let i = deck.length - 1; i > 0; i--) {
        const j = Math.floor(rnd() * (i + 1));
        [deck[i], deck[j]] = [deck[j] as string, deck[i] as string];
      }
      const hero = cards(deck.slice(0, 2).join(''));
      const board = cards(deck.slice(2, 6).join(''));
      const raw = Array.from({ length: 6 }, () => rnd() + 0.01);
      const sum = raw.reduce((a, b) => a + b, 0);
      const turn = raw.map((x) => x / sum);
      const rr = Array.from({ length: 6 }, () => rnd() + 0.01);
      const rs = rr.reduce((a, b) => a + b, 0);
      const spot = {
        toCall: 5 + rnd() * 30,
        winnable: 20 + rnd() * 60,
        behind: rnd() < 0.2 ? 0 : rnd() * 200,
        riverRatio: rnd() * 1.2,
        rake: rnd() * 0.05,
        river: { share: rr.map((x) => x / rs), n: 5 + rnd() * 40 },
        barrels:
          rnd() < 0.5 ? null : { spots: Math.floor(rnd() * 10), barrels: Math.floor(rnd() * 5) },
      };
      const ref = holdemTurnRiverPlanTurnPrice(hero, board, turn, 30, spot);
      const cells = holdemTurnPlanCells(hero, board);
      const mine = cells ? holdemTurnPlanCellsValue(cells, turn, { ...spot, riverCallZ: 1 }) : null;
      expect(mine === null).toBe(ref === null);
      if (!ref || !mine) continue;
      compared++;
      for (const k of ['value', 'barrel', 'riverCall', 'equity'] as const)
        expect(Math.abs(ref.central[k] - mine[k])).toBeLessThan(1e-9);
    }
    expect(compared).toBeGreaterThanOrEqual(100);
  });

  it('G-b: against an honest bettor the turn bluff-catcher a showdown price calls is folded: the plan prices his river barrel', () => {
    installDecisionHud(ownEvidenceHudPacket(HUD_PACKET_VERSION, HUD_PROFILE_VERSION));
    const s = ownEvidenceSpot({
      villainId: HONEST,
      hole: 'Kc8c',
      board: 'Kh9h4c2h7s',
      street: 'turn',
      line: 'b',
      depth: 150,
    });
    const off = decide(s, undefined);
    const on = decide(s, true);
    expect(off.value.action).toBe('call');
    expect(on.value.action).toBe('fold');
    expect(own(on.fired)).toEqual(['holdem_own_evidence_fold']);
    // the same shares priced as a showdown (the predecessor's turn price) would call
    const pot = Number(s.gs.pot);
    const toCall = Number(s.gs.players[1]!.bet);
    const sh = holdemOwnEvidenceShares(
      holdemTurnFacingWagerPeopleShares(toCall / (pot - toCall), 'b', 'single'),
      HOLDEM_TURN_FACING_BET_OWN_PRIOR_BETS,
      null,
      {
        kind: 'bet',
        street: 'turn',
        wagerOpps: 130,
        wagerHits: 19,
        valueShownOpps: 40,
        valueShownHits: 22,
        wsdOpps: 80,
        wsdHits: 58,
        foldToRaiseOpps: 0,
        foldToRaiseHits: 0,
      }
    );
    expect(sh.evidence).toBe(true);
    expect(sh.q).toBeLessThan(sh.q0);
    const shifted = holdemOwnEvidenceShifted(sh.share, sh.n, HOLDEM_OWN_EVIDENCE_Z);
    const eq = holdemTurnFacingWagerRegionEquities(s.hero.cards, s.gs.communityCards ?? []);
    let e = 0;
    for (let i = 0; i < 6; i++) e += (shifted[i] as number) * (eq!.wins[i] as number);
    expect(e * (pot + toCall) * 0.97 - toCall).toBeGreaterThan(0);
  });

  it('G-c: an unread bettor keeps the live decision on every spot (the option says _unread)', () => {
    clearDecisionHud();
    let entered = 0;
    for (const s of spotsAgainst('unread-villain-0001')) {
      const off = decide(s, undefined);
      const on = decide(s, true);
      expect(act(on.value)).toEqual(act(off.value));
      const f = own(on.fired);
      if (f.length) {
        entered++;
        expect(f).toEqual(['holdem_own_evidence_unread']);
      }
    }
    expect(entered).toBeGreaterThanOrEqual(100);
  });

  it('G-d: against the honest bettor no fold becomes a call; against the loose one no call becomes a fold', () => {
    installDecisionHud(ownEvidenceHudPacket(HUD_PACKET_VERSION, HUD_PROFILE_VERSION));
    const count = (villain: string) => {
      const c = { callToFold: 0, foldToCall: 0 };
      for (const s of spotsAgainst(villain)) {
        const off = decide(s, undefined).value.action;
        const on = decide(s, true).value.action;
        if (off === 'fold' && on === 'call') c.foldToCall++;
        if (off === 'call' && on === 'fold') c.callToFold++;
      }
      return c;
    };
    const honest = count(HONEST);
    const loose = count(LOOSE);
    expect(honest.foldToCall).toBe(0);
    expect(honest.callToFold).toBeGreaterThanOrEqual(20);
    expect(loose.callToFold).toBe(0);
    expect(loose.foldToCall).toBeGreaterThanOrEqual(20);
  });

  it('the direction rule, the evidence gate and the P = 0.75 threshold are symmetric', () => {
    expect(HOLDEM_OWN_EVIDENCE_Z).toBeCloseTo(0.6745, 4);
    expect(holdemOwnEvidenceDirection({ q: 0.2, q0: 0.3, evidence: true }, true)).toBe('fold');
    expect(holdemOwnEvidenceDirection({ q: 0.2, q0: 0.3, evidence: true }, false)).toBe(null);
    expect(holdemOwnEvidenceDirection({ q: 0.4, q0: 0.3, evidence: true }, false)).toBe('call');
    expect(holdemOwnEvidenceDirection({ q: 0.4, q0: 0.3, evidence: true }, true)).toBe(null);
    expect(holdemOwnEvidenceDirection({ q: 0.4, q0: 0.3, evidence: false }, false)).toBe(null);
    const p = (value: number, error: number) =>
      ({ equity: 0.3, value, error, call: value > error }) as HoldemFacingBetPrice;
    const z = HOLDEM_OWN_EVIDENCE_Z;
    expect(holdemOwnEvidenceRiverTakes(p(z * 10 + 0.01, 10), 'call')).toBe(true);
    expect(holdemOwnEvidenceRiverTakes(p(z * 10 - 0.01, 10), 'call')).toBe(false);
    expect(holdemOwnEvidenceRiverTakes(p(-z * 10 - 0.01, 10), 'fold')).toBe(true);
    expect(holdemOwnEvidenceRiverTakes(p(-z * 10 + 0.01, 10), 'fold')).toBe(false);
  });

  it('a HUD signal moves his shares but never narrows the error; a shown record narrows it', () => {
    const people = holdemTurnFacingWagerPeopleShares(0.6, 'b', 'single');
    const k = HOLDEM_TURN_FACING_BET_OWN_PRIOR_BETS;
    const none = holdemOwnEvidenceShares(people, k, null, null);
    const hud = holdemOwnEvidenceShares(people, k, null, {
      kind: 'bet',
      street: 'turn',
      wagerOpps: 130,
      wagerHits: 19,
      valueShownOpps: 40,
      valueShownHits: 22,
      wsdOpps: 80,
      wsdHits: 58,
    });
    expect(none.evidence).toBe(false);
    expect(none.q).toBeCloseTo(none.q0, 12);
    expect(hud.evidence).toBe(true);
    expect(hud.q).toBeLessThan(hud.q0);
    expect(hud.n).toBeCloseTo(none.n, 12);
    const rec = holdemOwnEvidenceShares(people, k, [4, 1, 1, 0, 0, 0], null);
    expect(rec.evidence).toBe(true);
    expect(rec.n).toBeCloseTo(none.n + 6, 12);
  });

  it('tournaments, the switch off and a raise decision are untouched; it never raises', () => {
    installDecisionHud(ownEvidenceHudPacket(HUD_PACKET_VERSION, HUD_PROFILE_VERSION));
    for (const s of spotsAgainst(HONEST).slice(0, 120)) {
      const t = structuredClone(s);
      (t.gs as { gameMode?: string; format?: string; tournamentId?: string }).gameMode =
        'tournament';
      (t.gs as { format?: string }).format = 'mtt';
      (t.gs as { tournamentId?: string }).tournamentId = 'mtt-1';
      const tOff = decide(t, undefined);
      const tOn = decide(t, true);
      expect(act(tOn.value)).toEqual(act(tOff.value));
      expect(own(tOn.fired)).toEqual([]);
      const off = decide(s, undefined);
      const offFalse = decide(s, false);
      expect(act(offFalse.value)).toEqual(act(off.value));
      expect(own(offFalse.fired)).toEqual([]);
      const on = decide(s, true);
      if (on.value.action !== off.value.action)
        expect(['fold', 'call', 'all_in']).toContain(on.value.action);
      if (off.value.action === 'raise' || off.value.action === 'bet')
        expect(act(on.value)).toEqual(act(off.value));
    }
  });

  it('its per-hand receipts are registered to the option', () => {
    expect((HAND_OPTION_RULE_RECEIPTS as Record<string, string>).holdem_own_evidence_call).toBe(
      OPTION
    );
    expect((HAND_OPTION_RULE_RECEIPTS as Record<string, string>).holdem_own_evidence_fold).toBe(
      OPTION
    );
  });
});
