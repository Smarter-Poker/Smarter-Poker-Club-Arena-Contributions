/**
 * LAW: A FACING-WAGER CALL IS PRICED ON THE BETTOR'S WAGER FREQUENCY, BOTH WAYS, FROM HIS FIRST OPPORTUNITY
 * (opponentWagerFrequencyPricesTheCall; default OFF, read `=== true`; PLO-OWNER lead-14 2026-12-04 lane AGGREAD;
 * docs/horse-option-authority.d/opponentWagerFrequencyPricesTheCall.md).
 *
 *  1. THE BRIDGE: his rate shrunk to people's measured rate by people's measured prior strength; non-value
 *     q = 1 - (1 - q0) f0 / rate; no record = people's share; a rate above people's raises q, below lowers it.
 *  2. NO COUNT STEP: no read of this option compares an opportunity / hand / wager count with a constant; the price
 *     moves on his FIRST opportunity and monotonically in his rate (and so do the NLH gate replacements).
 *  3. THE VERDICT: call when the EV at both band edges is above zero, fold when both are below, else the decision
 *     stands; never a raise.
 *  4. REAL RECORDED NODES (PLO4, PLO5, NLH; tables and Lightning; the deciding Horse's own cards only): a
 *     high-frequency record of the bettor turns a recorded fold into a call, a low-frequency record turns a recorded
 *     call into a fold, a raise or bet decision is never touched; off (absent, false, a truthy non-boolean) nothing
 *     changes. A fold-only or a call-only version of the verdict fails this law.
 *  5. COST: an applicable decision with the option on costs below 3x the same decision off (repository rounds).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  OWF_PEOPLE_PREFLOP,
  OWF_PEOPLE_RATE,
  OWF_PRIOR_OPPS_FIRST,
  OWF_PRIOR_OPPS_RAISE,
  opponentWagerFrequencyPriorMeans,
  owfBridge,
  owfEvidenceWeight,
  owfHoldemShares,
  owfShrunkRate,
  owfVerdict,
} from './HorseOpponentWagerFrequency.js';
import { maniacRaiseWidth, withManiacShrinkage } from './HorseOpponentExploit.js';
import {
  replayAt,
  replayProfiles,
  stateAt,
  type ComplaintAction,
  type ExtractedHand,
} from './HorseComplaintReplay.js';
import {
  clearDecisionRecord,
  installDecisionRecord,
} from './opponentRecord/OpponentRecordDecision.js';
import { opponentRecordRead, type RecordReadContext } from './opponentRecord/OpponentRecordRead.js';
import { OPPONENT_RECORD_CONSTANTS } from './opponentRecord/OpponentRecordConstants.js';
import type { WagerCells } from './opponentRecord/OpponentWagerRead.js';
import {
  HUD_PACKET_VERSION,
  clearDecisionHud,
  installDecisionHud,
} from './opponentHud/OpponentHud.js';
import { HUD_PROFILE_VERSION } from './opponentHud/OpponentHudProfile.js';
import { measureRelativeCost } from '../testing/relativeCost.js';

const OPTION = 'opponentWagerFrequencyPricesTheCall';
const COST_LIMIT = 3;
interface FixNode {
  hand: ExtractedHand;
  ord: number;
  street: 'turn' | 'river';
  kind: 'bet' | 'raise';
  expect: 'high_record_call' | 'low_record_fold' | 'untouched';
  offAction: string;
  lightning: boolean;
  tag: string;
  game: 'plo4' | 'plo5' | 'nlh';
  bettorSeat: number;
}
const FIX = JSON.parse(
  readFileSync(new URL('./HorseOpponentWagerFrequency.fixture.json', import.meta.url), 'utf8')
) as { nodes: FixNode[]; productionOpts: Record<string, unknown> };
const PROD = FIX.productionOpts;
const prof = replayProfiles('cash')[0];
const SEEDS = [1, 7, 42];
const kinds = (r: { kinds: Record<string, unknown> }) => Object.keys(r.kinds);
const stateOf = (n: FixNode) =>
  stateAt(n.hand, n.hand.actions.find((a) => a.ord === n.ord) as ComplaintAction);

/**
 * v2: the bettor's ONE record as the decision's record field (packet.wag, his cells in this game): every turn/river
 * line's frequency [opps, wagers], his called-and-resolved wagers [n, non-value] and his folds to a raise [opps, folds].
 * HIGH = he wagers every opportunity and every resolved wager of his was non-value (a frequent bluffer);
 * LOW = he rarely wagers and his resolved wagers are value (an honest, rare bettor). Shown outcomes only.
 */
type Rec = 'high' | 'low';
function cellsOf(rec: Rec, opps: number): WagerCells {
  const f: WagerCells['f'] = {};
  const sh: WagerCells['s'] = {};
  const r: WagerCells['r'] = {};
  const shown = Math.max(1, Math.round(opps / 2));
  for (const st of ['t', 'r']) {
    for (const pl of ['hu', 'mw']) {
      for (const ln of ['stab', 'lead', 'raise'])
        f[`${st}.${ln}.${pl}`] = [opps, rec === 'high' ? opps : 0];
      r[`${st}.${pl}`] = [opps, rec === 'high' ? Math.round(opps * 0.8) : Math.round(opps * 0.1)];
    }
    for (const ln of ['stab', 'lead', 'raise'])
      sh[`${st}.${ln}`] = [shown, rec === 'high' ? shown : 0];
  }
  return { f, s: sh, r };
}
const bettorOf = (n: FixNode) =>
  (stateOf(n).gs as unknown as { players: Array<{ seat: number; user_id: string }> }).players.find(
    (p) => p.seat === n.bettorSeat
  )!.user_id;
/** The HUD packet production carried at the recorded node (omahaOpponentLifetimeHud on): his line statistics. */
function installHud(n: FixNode, rec: Rec, opps: number): void {
  const lc: Record<string, [number, number]> = {};
  for (const s of ['t', 'r']) {
    for (const l of ['stab', 'lead'])
      for (const p of ['hu', 'mw']) lc[`${s}.${l}.${p}`] = [opps, rec === 'high' ? opps : 0];
    lc[`${s}.rBet`] = [opps, rec === 'high' ? opps : 0];
  }
  installDecisionHud({
    v: HUD_PACKET_VERSION,
    family: n.game,
    pv: HUD_PROFILE_VERSION,
    pri: {},
    opp: { [bettorOf(n)]: { hands: opps, eff: {}, rc: {}, lc } },
  });
}
function withHudOnly<T>(n: FixNode, fn: () => T): T {
  installHud(n, 'high', 60);
  try {
    return fn();
  } finally {
    clearDecisionHud();
  }
}
function withRecord<T>(n: FixNode, rec: Rec, fn: () => T, opps = 1000, allGames = false): T {
  const uid = bettorOf(n);
  installHud(n, rec, opps);
  const ctx = {
    family: n.game,
    mode: 'cash',
    size: 'hu',
    speed: n.lightning ? 'lightning' : 'table',
  } as RecordReadContext;
  installDecisionRecord({
    v: 1,
    ctx,
    constants: OPPONENT_RECORD_CONSTANTS.version,
    opponents: { [uid]: opponentRecordRead({}, ctx, OPPONENT_RECORD_CONSTANTS) },
    // worst case for the cost: his cells in every game (the read walks every game's evidence)
    wag: {
      [uid]: allGames
        ? { plo4: cellsOf(rec, opps), plo5: cellsOf(rec, opps), nlh: cellsOf(rec, opps) }
        : { [n.game]: cellsOf(rec, opps) },
    },
  });
  try {
    return fn();
  } finally {
    clearDecisionRecord();
    clearDecisionHud();
  }
}

describe('the bridge: people-measured, two-sided, his own count is the uncertainty', () => {
  it('the people rates and prior strengths are measured cells (people only, fit Nov 4-19)', () => {
    expect(Object.keys(OWF_PEOPLE_RATE).length).toBe(30);
    for (const [k, [f0, n]] of Object.entries(OWF_PEOPLE_RATE)) {
      expect(k).toMatch(/^(nlh|plo4|plo5)\.[tr]\.(stab\.(hu|mw)|lead\.(hu|mw)|rBet)$/);
      expect(f0).toBeGreaterThan(0);
      expect(f0).toBeLessThan(1);
      expect(n).toBeGreaterThanOrEqual(35);
    }
    expect(OWF_PRIOR_OPPS_FIRST).toBe(14.6);
    expect(OWF_PRIOR_OPPS_RAISE).toBe(41.6);
  });
  it('no record is the people share; above people raises the non-value share, below lowers it', () => {
    const none = owfBridge('plo4', { stat: 'r.stab.hu', opps: 0, wagers: 0 }, 0.4)!;
    expect(none.q).toBeCloseTo(0.4, 9);
    expect(none.qLo).toBeLessThan(0.4);
    expect(none.qHi).toBeGreaterThan(0.4);
    const often = owfBridge('plo4', { stat: 'r.stab.hu', opps: 20, wagers: 20 }, 0.4)!;
    const rare = owfBridge('plo4', { stat: 'r.stab.hu', opps: 20, wagers: 0 }, 0.4)!;
    expect(often.q).toBeGreaterThan(0.4);
    expect(rare.q).toBeLessThan(0.4);
    expect(owfBridge('plo4', { stat: 'r.nope', opps: 1, wagers: 1 }, 0.4)).toBeNull();
    expect(owfBridge('plo4', { stat: 'r.stab.hu', opps: 1, wagers: 1 }, null)).toBeNull();
  });
  it('his shown record dominates the frequency as it grows (prior means converge on the shown rate)', () => {
    const br = owfBridge('nlh', { stat: 'r.lead.hu', opps: 40, wagers: 40 }, 0.35)!;
    const thin = opponentWagerFrequencyPriorMeans(br, 0, 0, 9.5);
    expect(thin.mean).toBeCloseTo(br.q, 9);
    expect(thin.lo).toBeLessThanOrEqual(thin.mean);
    expect(thin.hi).toBeGreaterThanOrEqual(thin.mean);
    const shares = owfHoldemShares(
      [0.2, 0.2, 0.2, 0.2, 0.1, 0.1],
      [0.2, 0.2, 0.2, 0.2, 0.1, 0.1],
      2,
      9.5,
      0,
      0.8
    );
    expect(shares.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 9);
    expect(1 - (shares[0]! + shares[1]!)).toBeCloseTo(0.8, 9);
  });
});

describe('no fixed count step: the price moves from his first opportunity', () => {
  it('one wager in one opportunity moves q up, one check moves it down; q is strictly monotone in his rate', () => {
    for (const stat of ['t.stab.hu', 'r.lead.hu', 'r.rBet'] as const) {
      const q0 = owfBridge('plo5', { stat, opps: 0, wagers: 0 }, 0.3)!.q;
      expect(owfBridge('plo5', { stat, opps: 1, wagers: 1 }, 0.3)!.q).toBeGreaterThan(q0);
      expect(owfBridge('plo5', { stat, opps: 1, wagers: 0 }, 0.3)!.q).toBeLessThan(q0);
      let prev = -1;
      for (let w = 0; w <= 30; w++) {
        const q = owfBridge('plo5', { stat, opps: 30, wagers: w }, 0.3)!.q;
        if (q > 0) expect(q).toBeGreaterThan(prev);
        prev = q;
      }
      // the band is his posterior's own sd: it holds n + K + 1 observations at every n, never a step
      for (let n = 0; n <= 60; n++) {
        const b = owfBridge('plo5', { stat, opps: n, wagers: n }, 0.3)!;
        expect(b.sd * b.sd * (n + b.k + 1)).toBeCloseTo(b.rate * (1 - b.rate), 9);
      }
    }
  });
  it('the NLH gate replacements read continuously: width and weight move from the first hand, no floor', () => {
    expect(owfEvidenceWeight(0)).toBe(0);
    let prev = 0;
    for (let n = 1; n <= 40; n++) {
      const w = owfEvidenceWeight(n);
      expect(w).toBeGreaterThan(prev);
      prev = w;
    }
    const p0 = OWF_PEOPLE_PREFLOP['pfr.full']![0];
    let width = owfShrunkRate(0, 0, p0, 24.2);
    expect(width).toBeCloseTo(p0, 9);
    for (let n = 1; n <= 30; n++) {
      const next = owfShrunkRate(n, n, p0, 24.2);
      expect(next).toBeGreaterThan(width);
      width = next;
    }
    // a raise-every-hand player at 10 decayed hands has a maniac width (the gate's floor was 15)
    const read = {
      version: 1,
      envelope: 'x',
      scope: 'holdem:full:cash',
      stats: {},
    } as unknown as Parameters<typeof withManiacShrinkage>[0];
    const shrunk = withManiacShrinkage(
      read,
      { hands: 10, pfr: 10, threeBet: 0, threeBetOpp: 0 } as never,
      'holdem:full:cash' as never
    );
    expect(shrunk?.maniacShrunk?.open).toBeGreaterThan(0.35);
    expect(
      maniacRaiseWidth({
        ...shrunk!,
        maniacGate: { hands: 10, threeBetOpp: 0, pfrLine: 0.3, pfrBeyond: 0, pfrBeyondLine: false },
      } as never)
    ).toBeGreaterThan(0.35);
  });
  it('the option source holds no count-versus-constant comparison', () => {
    const files = [
      readFileSync(new URL('./HorseOpponentWagerFrequency.ts', import.meta.url), 'utf8'),
      ...['owfOmahaReads', 'holdemWagerFrequencyPriced', 'withManiacShrinkage'].map((fn) => {
        const src = readFileSync(
          new URL(
            fn === 'withManiacShrinkage' ? './HorseOpponentExploit.ts' : './HorseLogic.ts',
            import.meta.url
          ),
          'utf8'
        );
        const at = src.indexOf(
          fn === 'holdemWagerFrequencyPriced'
            ? 'private static holdemWagerFrequencyPriced('
            : `function ${fn}(`
        );
        expect(at, fn).toBeGreaterThan(0);
        const end =
          fn === 'holdemWagerFrequencyPriced'
            ? src.indexOf('\n  }\n', at)
            : src.indexOf('\n}\n', at);
        expect(end, fn).toBeGreaterThan(at);
        return src.slice(at, end);
      }),
    ];
    const STEP =
      /\b(opps|hands|wagers|shown|n|count|bets|threeBetOpp)\s*(<|<=|>|>=)\s*([1-9]\d*(\.\d+)?)\b/;
    for (const s of files) {
      const code = s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      const m = STEP.exec(code);
      expect(m?.[0] ?? null).toBeNull();
    }
  });
});

describe('the verdict is two-sided with a band, and never names a raise', () => {
  it('call above, fold below, else stands', () => {
    expect(owfVerdict(1, 2)).toBe('call');
    expect(owfVerdict(-2, -1)).toBe('fold');
    expect(owfVerdict(-1, 1)).toBeNull();
    expect(owfVerdict(null, 1)).toBeNull();
  });
});

describe('real recorded nodes: both directions, every game, never a raise', () => {
  it('the fixture covers both directions in PLO4, PLO5 and NLH, the turn, the river, a raise, Lightning and an untouched bet/raise', () => {
    for (const g of ['plo4', 'plo5', 'nlh']) {
      const ns = FIX.nodes.filter((n) => n.game === g);
      expect(
        ns.some((n) => n.expect === 'high_record_call'),
        g
      ).toBe(true);
      expect(
        ns.some((n) => n.expect === 'low_record_fold'),
        g
      ).toBe(true);
      expect(
        ns.some((n) => n.expect === 'untouched'),
        g
      ).toBe(true);
      expect(
        ns.some((n) => n.lightning),
        g
      ).toBe(true);
    }
    expect(FIX.nodes.some((n) => n.kind === 'raise' && n.expect !== 'untouched')).toBe(true);
    for (const n of FIX.nodes) expect(Object.keys(n.hand.horseHoleCards ?? {})).toHaveLength(1);
  });
  /**
   * Cases whose meaning legitimately changed (listed, never dropped):
   *  - V2_STANDS: v2's read moves in the expected direction at this node but not across the price; the decision
   *    stands (ON = OFF), never the other way. plo4-turn-bet-l2f: his honest record (0 non-value of 500 resolved)
   *    still reads q ~ .16 (people's between-player spread is narrow, tau .15-.34) and the call still pays at the
   *    price; nlh-turn-bet-h2c: people's NLH turn non-value share is already ~.92, so a pure-bluffer record cannot
   *    read above it.
   *  - MAIN_MOVED: main's code (1274b1c3, with v1 merged, no v2, no one-record) already moved the recorded off decision
   *    at this node; v1 alone (0586ab2f) gave the recorded action. The baseline is main's.
   */
  const V2_STANDS = new Set(['plo4-turn-bet-l2f', 'nlh-turn-bet-h2c']);
  const MAIN_MOVED: Record<string, string[]> = { 'nlh-turn-bet-l2f': ['call', 'raise'] };
  it('the listed cases are fixture nodes and every game keeps both directions after them', () => {
    const tags = new Set(FIX.nodes.map((n) => n.tag));
    for (const t of [...V2_STANDS, ...Object.keys(MAIN_MOVED)]) expect(tags.has(t), t).toBe(true);
    for (const g of ['plo4', 'plo5', 'nlh'] as const)
      for (const e of ['high_record_call', 'low_record_fold'] as const)
        expect(
          FIX.nodes.some((n) => n.game === g && n.expect === e && !V2_STANDS.has(n.tag)),
          `${g} ${e}`
        ).toBe(true);
  });
  for (const n of FIX.nodes)
    it(`${n.tag} ${n.street} ${n.kind}: ${n.expect}`, () => {
      const st = stateOf(n);
      const high = (o: Record<string, unknown>) =>
        withRecord(n, 'high', () => kinds(replayAt(st, prof, SEEDS, o)));
      const low = (o: Record<string, unknown>) =>
        withRecord(n, 'low', () => kinds(replayAt(st, prof, SEEDS, o)));
      // the recorded node: production's options and HUD packet, no record field (as recorded; v1's baseline)
      expect(withHudOnly(n, () => kinds(replayAt(st, prof, SEEDS, PROD)))).toEqual(
        MAIN_MOVED[n.tag] ?? [n.offAction]
      );
      // the baseline of this option: the same decision WITH his record field, the option off
      const offHigh = high(PROD);
      const offLow = low(PROD);
      for (const v of [false, 'true', 1]) {
        expect(high({ ...PROD, [OPTION]: v })).toEqual(offHigh);
        expect(low({ ...PROD, [OPTION]: v })).toEqual(offLow);
      }
      const onHigh = high({ ...PROD, [OPTION]: true });
      const onLow = low({ ...PROD, [OPTION]: true });
      if (V2_STANDS.has(n.tag)) {
        if (n.expect === 'high_record_call') expect(onHigh).toEqual(offHigh);
        if (n.expect === 'low_record_fold') expect(onLow).toEqual(offLow);
      } else {
        // the recorded fold (call) seeds turn; a seed whose off decision is a raise is never touched
        const to = (off: string[], from: string, into: string) =>
          [...new Set(off.map((k) => (k === from ? into : k)))].sort();
        if (n.expect === 'high_record_call') expect(onHigh).toEqual(to(offHigh, 'fold', 'call'));
        if (n.expect === 'low_record_fold') expect(onLow).toEqual(to(offLow, 'call', 'fold'));
        if (!MAIN_MOVED[n.tag] && n.expect !== 'untouched')
          expect(n.expect === 'high_record_call' ? onHigh : onLow).toEqual([
            n.expect === 'high_record_call' ? 'call' : 'fold',
          ]);
      }
      if (n.expect === 'untouched') {
        expect(onHigh).toEqual(offHigh);
        expect(onLow).toEqual(offLow);
      }
      // never a raise: every aggressive action ON is already the decision OFF with the same record field
      for (const [on, off] of [
        [onHigh, offHigh],
        [onLow, offLow],
      ] as const)
        for (const k of on) if (!['fold', 'call', 'all_in'].includes(k)) expect(off).toContain(k);
    });
});

describe('cost: an applicable decision on costs below 3x the same decision off', () => {
  it(`ratio < ${COST_LIMIT} on the fixture's applicable nodes (PLO turn/river bets, raises, NLH)`, () => {
    const nodes = FIX.nodes.filter((n) => n.expect !== 'untouched');
    const sts = nodes.map(stateOf);
    const run = (o: Record<string, unknown>) => () => {
      for (let i = 0; i < nodes.length; i++)
        withRecord(
          nodes[i]!,
          i % 2 ? 'high' : 'low',
          () => replayAt(sts[i]!, prof, [1], o),
          30,
          true
        );
    };
    const c = measureRelativeCost(run({ ...PROD, [OPTION]: true }), run(PROD), {
      warmupRounds: 3,
      rounds: 15,
    });
    console.info(`owf cost ratio (worst case: his cells in every game) ${c.ratio.toFixed(3)}`);
    expect(c.ratio).toBeLessThan(COST_LIMIT);
  });
});
